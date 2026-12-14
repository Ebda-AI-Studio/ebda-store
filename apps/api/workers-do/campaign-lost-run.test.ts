/**
 * A campaign whose send run was lost, on real workerd and the store's own Durable Object. The real send handler dies at its Nth
 * call to the store or the mailer, for every N until a run survives; once with that call not made, once with the call made and only
 * its answer lost. Then the sweep stops the campaign, the merchant presses Send again, and the dead run wakes up late.
 * Nobody may have the mail twice; at worst one person has none, and the campaign says so.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { createDoClient } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

const h = vi.hoisted(() => ({
  handlers: {} as Record<string, (a: unknown) => Promise<unknown>>,
  queueDown: false,
  mail: (async () => ({ id: 'm' })) as (store: unknown, m: { to: string }) => Promise<unknown>,
}));
vi.mock('../src/lib/derived-secret', () => ({ derivedSecret: () => Buffer.alloc(32, 7) }));
vi.mock('../src/lib/campaign-send-pacer', () => ({ awaitCampaignSendSlot: async () => true }));
vi.mock('../src/services/store-mailer.service', () => ({
  StoreMailer: { sendMarketingEmail: (s: unknown, m: { to: string }) => h.mail(s, m) },
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: async () => 'sent' }));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    send: async () => {
      if (h.queueDown) throw new Error('queue refused');
    },
    createFunction: (cfg: { id: string }, handler: never) => {
      h.handlers[cfg.id] = handler;
      return { id: cfg.id };
    },
  },
}));

import '../src/lib/store-scope-resolver'; // as the worker does at start
import '../src/lib/inngest/functions/campaign-send';
import { handleStuckCampaignSweep } from '../src/lib/inngest/functions/campaign-stuck-sweep';
import { CampaignQueueUnreachable, requestCampaignSend } from '../src/services/campaign.service';
import { storeDb, storeWriter } from '../src/lib/repo-factory';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: never;
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PEOPLE = ['a@example.test', 'b@example.test', 'c@example.test'];
const HOUR = 3_600_000;

class Died extends Error {}
let callsLeft = Infinity;
let effectKept = false;
/** One call to the outside. The last one is either not made, or made with its answer lost; after it the process is gone. */
async function mortal<T>(call: () => Promise<T>): Promise<T> {
  if (callsLeft < 0) throw new Died('gone');
  callsLeft -= 1;
  if (callsLeft >= 0) return call();
  if (effectKept) await call();
  throw new Died('gone');
}

const realStub = (id: string) => e.STORE_DO.get(e.STORE_DO.idFromName(id));
const mortalNamespace = new Proxy(e.STORE_DO, {
  get(ns, key) {
    if (key !== 'get') {
      const v = Reflect.get(ns, key);
      return typeof v === 'function' ? v.bind(ns) : v;
    }
    return (id: DurableObjectId) => {
      const stub = ns.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return new Proxy(stub, {
        get: (s, op: string) =>
          op === 'query' || op === 'mutate'
            ? (...a: unknown[]) => mortal(() => s[op]!(...a))
            : Reflect.get(s, op),
      });
    };
  },
});

const run = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const stepWith = (memo: Map<string, unknown>) => ({
  run: async (id: string, fn: () => Promise<unknown>) => {
    if (!memo.has(id)) memo.set(id, JSON.parse(JSON.stringify((await fn()) ?? null)));
    return memo.get(id);
  },
  sleepUntil: async () => undefined,
});

async function shop(n: number) {
  const id = `0c0a0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const T = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?2, 'owner', 'do', 'active', ?3, ?3)"
  )
    .bind(id, `camp-${n}`, T)
    .run();
  await realStub(id).seed({
    store: { id, slug: `camp-${n}`, name: 'Shop', currency: 'EGP', createdAt: T, updatedAt: T },
    products: [],
  });
  const at = new Date(T - 3 * HOUR);
  const db = createDoClient(
    q => realStub(id).query(id, q as never),
    m => realStub(id).mutate(id, m as never)
  ) as any;
  for (const email of PEOPLE)
    await db.newsletterSubscriber.create({
      data: { storeId: id, email, isActive: true, language: 'en' },
    });
  const campaign = await db.campaign.create({
    data: {
      storeId: id,
      name: 'Sale',
      subject: 'Sale',
      bodyHtml: '<p>x</p>',
      localeStrategy: 'en',
      status: 'scheduled',
      scheduledAt: at,
    },
  });
  return { id, campaignId: campaign.id as string, at };
}

describe('a lost campaign run on the store DO', () => {
  beforeAll(async () => {
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS);
    setCfBindings({ ...e, STORE_DO: mortalNamespace } as unknown as CfBindings);
    process.env.CAMPAIGN_UNSUBSCRIBE_SECRET = 'test-only';
    process.env.API_URL = 'https://api.test';
    process.env.CAMPAIGN_SEND_THROTTLE_MS = '0';
  });

  it.each([
    ['the call was never made', false, 0],
    ['the call was made and its answer lost', true, 1000],
  ])(
    'dies at every step, %s: nobody is mailed twice, at most one is missed and the merchant is told',
    async (_name, kept, base) => {
      let deaths = 0;
      let missed = 0;
      let closed = 0;
      for (let n = 0; ; n++) {
        const s = await shop(base + n);
        const got: string[] = [];
        h.mail = (_s, m) =>
          mortal(async () => {
            got.push(m.to);
            return { id: `m-${got.length}` };
          });
        const memo = new Map<string, unknown>();
        const send = (at: Date, m: Map<string, unknown>) =>
          run(() =>
            h.handlers['campaign-send']!({
              event: {
                data: { campaignId: s.campaignId, storeId: s.id, scheduledAt: at.toISOString() },
              },
              step: stepWith(m),
            })
          );
        const campaign = () =>
          run(async () =>
            ((await storeDb(s.id)) as any).campaign.findFirst({ where: { id: s.campaignId } })
          );

        effectKept = kept;
        callsLeft = n;
        await send(s.at, memo).catch(() => undefined);
        const survived = callsLeft >= 0;
        callsLeft = Infinity;
        if (survived) {
          expect(got.sort()).toEqual(PEOPLE);
          break;
        }
        deaths++;
        const where = `died at call ${n}`;

        // No sign of life for three hours.
        await runInDurableObject(realStub(s.id), (_i, st) => {
          st.storage.sql.exec('UPDATE campaigns SET updated_at = ?', Date.now() - 3 * HOUR);
        });
        const before = await campaign();
        // Nobody left to mail (every mail went out or was started): the sweep closes it. Anybody left: back to draft.
        const rows: { status: string; error: string | null }[] = await run(async () =>
          ((await storeDb(s.id)) as any).campaignRecipient.findMany({
            where: { campaignId: s.campaignId },
          })
        );
        const done = rows.length > 0 && rows.every(r => r.status !== 'queued' || r.error);
        const mailed = got.length;
        const swept = await run(() =>
          handleStuckCampaignSweep(stepWith(new Map()) as never, {
            data: { alarm: true, storeId: s.id },
          })
        );
        if (before.status !== 'sent') {
          expect(swept, where).toEqual({ stopped: 1 });
          expect(got.length, where).toBe(mailed); // the sweep mails nobody
          if (done) {
            closed++;
            expect(await campaign(), where).toMatchObject({ status: 'sent', lastError: null });
          } else {
            expect(await campaign(), where).toMatchObject({
              status: 'draft',
              lastError: 'SEND_STALLED',
            });
            const again = await run(() => requestCampaignSend(s.id, s.campaignId));
            await send(again.scheduledAt, new Map());
          }
        }
        await send(s.at, memo).catch(() => undefined); // the lost run wakes up

        expect(new Set(got).size, `${where}: ${got.join()}`).toBe(got.length);
        expect(got.length, where).toBeGreaterThanOrEqual(PEOPLE.length - 1);
        const end = await campaign();
        if (got.length < PEOPLE.length) {
          missed++;
          expect(end.failedCount, where).toBe(1);
        }
        const open = await run(async () =>
          ((await storeDb(s.id)) as any).campaignRecipient.count({
            where: { campaignId: s.campaignId, status: 'queued' },
          })
        );
        expect(open, where).toBe(0);
      }
      expect(deaths).toBeGreaterThan(20);
      // The case the marker exists for did happen: the run died between "started" and the mail.
      expect(missed).toBeGreaterThan(0);
      expect(closed).toBeGreaterThan(0);
    },
    240_000
  );

  /** One shop outside the death walk: its send handler, its sweep, its rows. */
  async function alive(n: number) {
    const s = await shop(n);
    callsLeft = Infinity;
    const got: string[] = [];
    h.mail = async (_s, m) => ({ id: `m-${got.push(m.to)}` });
    return {
      ...s,
      got,
      send: (at: Date, step: unknown, campaignId = s.campaignId) =>
        run(() =>
          h.handlers['campaign-send']!({
            event: { data: { campaignId, storeId: s.id, scheduledAt: at.toISOString() } },
            step,
          })
        ),
      sweep: () =>
        run(() =>
          handleStuckCampaignSweep(stepWith(new Map()) as never, {
            data: { alarm: true, storeId: s.id },
          })
        ),
      read: (campaignId = s.campaignId) =>
        run(async () =>
          ((await storeDb(s.id)) as any).campaign.findFirst({ where: { id: campaignId } })
        ),
      quietFor: (ms: number, campaignId = s.campaignId) =>
        runInDurableObject(realStub(s.id), (_i, st) => {
          st.storage.sql.exec(
            'UPDATE campaigns SET updated_at = ? WHERE id = ?',
            Date.now() - ms,
            campaignId
          );
        }),
    };
  }

  it('a campaign that has been sending for hours shows life with every batch and is not stopped', async () => {
    const s = await alive(2000);
    const steps = stepWith(new Map());
    const deliver = h.mail;
    const sweeps: unknown[] = [];
    h.mail = async (store, m) => {
      sweeps.push(await s.sweep()); // the hourly sweep comes in the middle of the batch
      return deliver(store, m);
    };
    await s.send(s.at, {
      ...steps,
      run: async (id: string, fn: () => Promise<unknown>) => {
        if (id.startsWith('batch-')) await s.quietFor(3 * HOUR);
        return steps.run(id, fn);
      },
    });
    expect(sweeps).toEqual(PEOPLE.map(() => ({ stopped: 0 })));
    expect(s.got.sort()).toEqual(PEOPLE);
    expect(await s.read()).toMatchObject({ status: 'sent', sentCount: 3, lastError: null });
  });

  it('a campaign that waits behind another of the shop is not taken for lost; once the line is quiet it is', async () => {
    const s = await alive(2001);
    const waiting = await createDoClient(
      q => realStub(s.id).query(s.id, q as never),
      m => realStub(s.id).mutate(s.id, m as never)
    ).campaign.create({
      data: {
        storeId: s.id,
        name: 'Second',
        subject: 'Second',
        bodyHtml: '<p>x</p>',
        localeStrategy: 'en',
        status: 'scheduled',
        scheduledAt: s.at,
      } as never,
    });
    const status = async () => (await s.read(waiting.id)).status;
    await s.quietFor(3 * HOUR, waiting.id);
    const deliver = h.mail;
    const sweeps: unknown[] = [];
    h.mail = async (store, m) => {
      sweeps.push(await s.sweep());
      return deliver(store, m);
    };
    await s.send(s.at, stepWith(new Map())); // the first one sends while the second waits
    expect(sweeps).toEqual(PEOPLE.map(() => ({ stopped: 0 })));
    // The first one has just ended; the second takes its turn within minutes.
    expect(await s.sweep()).toEqual({ stopped: 0 });
    expect(await status()).toBe('scheduled');
    // Its turn never came: now it is lost.
    await s.quietFor(3 * HOUR);
    expect(await s.sweep()).toEqual({ stopped: 1 });
    expect(await status()).toBe('draft');
  });

  it('a late run that finds no room in the limit does not fail the campaign the merchant has sent again', async () => {
    const s = await alive(2002);
    const late = new Map<string, unknown>();
    const steps = stepWith(late);
    await s
      .send(s.at, {
        ...steps,
        run: async (id: string, fn: () => Promise<unknown>) => {
          if (id === 'materialize') throw new Died('gone');
          return steps.run(id, fn);
        },
      })
      .catch(() => undefined);
    expect(late.get('claim')).toBe(true);
    await s.quietFor(3 * HOUR);
    expect(await s.sweep()).toEqual({ stopped: 1 });
    const again = await run(() => requestCampaignSend(s.id, s.campaignId));

    const deliver = h.mail;
    let lateSaid: unknown;
    h.mail = async (store, m) => {
      if (!lateSaid) {
        process.env.CAMPAIGN_DAILY_SEND_CAP = '1';
        lateSaid = await s.send(s.at, stepWith(late));
        delete process.env.CAMPAIGN_DAILY_SEND_CAP;
      }
      return deliver(store, m);
    };
    await s.send(again.scheduledAt, stepWith(new Map()));
    expect(lateSaid).toEqual({ aborted: 'DAILY_CAP_EXCEEDED' }); // the case did happen
    expect(s.got.sort()).toEqual(PEOPLE);
    expect(await s.read()).toMatchObject({ status: 'sent', sentCount: 3, lastError: null });
  });

  it('when the queue refuses a Send, the stop reason stays and the sweep can still close the campaign later', async () => {
    const s = await alive(3003);
    await s.send(s.at, stepWith(new Map()));
    expect(await s.read()).toMatchObject({ status: 'sent', sentCount: 3 });
    // A campaign stopped earlier after three mails, while a fourth person has joined the list.
    await runInDurableObject(realStub(s.id), (_i, st) => {
      st.storage.sql.exec(
        "UPDATE campaigns SET status = 'draft', last_error = 'SEND_STALLED', scheduled_at = NULL WHERE id = ?",
        s.campaignId
      );
    });
    const late = await run(async () =>
      ((await storeWriter(s.id)) as any).newsletterSubscriber.create({
        data: { storeId: s.id, email: 'd@example.test', isActive: true, language: 'en' },
      })
    );
    const before = await s.read();

    h.queueDown = true;
    try {
      await expect(run(() => requestCampaignSend(s.id, s.campaignId))).rejects.toBeInstanceOf(
        CampaignQueueUnreachable
      );
    } finally {
      h.queueDown = false;
    }
    expect(await s.read()).toMatchObject({
      status: 'draft',
      lastError: 'SEND_STALLED',
      recipientCount: before.recipientCount,
    });

    // The new person leaves: nobody is left, and the sweep still finds the campaign by its stop reason and closes it.
    await run(async () =>
      ((await storeWriter(s.id)) as any).newsletterSubscriber.update({
        where: { id: late.id },
        data: { isActive: false },
      })
    );
    await s.sweep(); // closing a campaign stopped before is not a new stop, so the count stays 0
    expect(await s.read()).toMatchObject({ status: 'sent', lastError: null });
  });
});
