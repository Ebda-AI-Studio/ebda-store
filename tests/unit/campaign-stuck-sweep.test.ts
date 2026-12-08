/**
 * A campaign whose send run was lost. The real send handler runs against the in-memory store and dies at its Nth database
 * call or mail, for every N until a run survives. After each death: the sweep stops the campaign, the next campaign starts,
 * the merchant continues the first one, the dead run wakes up late, and nobody has the same mail twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakePrisma,
  storeRow,
  subscriberRow,
  uuid,
  STORE_A,
  type FakeDb,
} from '../helpers/campaign-fake-db';

const h = vi.hoisted(() => {
  process.env.API_URL = 'https://api.test';
  process.env.CAMPAIGN_UNSUBSCRIBE_SECRET = 'unit-test-secret';
  return {
    prisma: null as any,
    handlers: {} as Record<string, any>,
    mail: vi.fn(),
    alert: vi.fn(async (_a: unknown) => 'sent'),
  };
});

vi.mock('@api/lib/campaign-send-pacer', () => ({ awaitCampaignSendSlot: async () => true }));
vi.mock('@api/lib/store-operational', () => ({
  storeOperational: async () => true,
  assertStoreOperational: async () => undefined,
}));
vi.mock('@api/lib/jobs/store-db', async orig => ({
  ...(await orig<typeof import('@api/lib/jobs/store-db')>()),
  storeActiveForJob: async () => true,
  acrossStoresDb: async (_e: unknown, fn: (id: string, db: unknown) => Promise<void>) =>
    fn(STORE_A, h.prisma),
}));
vi.mock('@ebda/database', () => ({
  get prisma() {
    return h.prisma;
  },
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  runInStoreScope: (_s: string, fn: () => unknown) => fn(),
  withStore: (_s: string, fn: (tx: unknown) => unknown) => fn(h.prisma),
}));
vi.mock('@api/services/store-mailer.service', () => ({
  StoreMailer: { sendMarketingEmail: h.mail },
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async () => undefined),
    createFunction: (cfg: { id: string }, handler: unknown) => {
      h.handlers[cfg.id] = handler;
      return { id: cfg.id };
    },
  },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));

import '@api/lib/inngest/functions/campaign-send';
import { handleStuckCampaignSweep } from '@api/lib/inngest/functions/campaign-stuck-sweep';
import { requestCampaignSend } from '@api/services/campaign.service';

const HOUR = 60 * 60 * 1000;
const START = new Date('2026-12-01T10:00:00Z').getTime();
const PEOPLE = ['a@x.test', 'b@x.test', 'c@x.test'];

let db: FakeDb;
/** Calls left before the process "dies"; from then on every call of that run fails. */
let callsLeft = Infinity;
class Died extends Error {}
const live = () => {
  if (callsLeft <= 0) throw new Died('process died');
  callsLeft -= 1;
};

/** Every call can be the last one; a call that happens takes effect (the crash comes after it, or before the next). */
function mortal(prisma: Record<string, any>) {
  return new Proxy(prisma, {
    get(target, table: string) {
      const t = target[table];
      // the shop's own row (name, plan) is read from the platform directory, not a step of the send
      if (table === 'store') return t;
      if (typeof t === 'function')
        return (...a: unknown[]) => {
          live();
          return t(...a);
        };
      if (!t || typeof t !== 'object') return t;
      return new Proxy(t, {
        get: (tt, op: string) =>
          typeof tt[op] === 'function'
            ? async (...a: unknown[]) => {
                live();
                return tt[op](...a);
              }
            : tt[op],
      });
    },
  });
}

function addCampaign(subject: string) {
  const row = {
    id: uuid(),
    storeId: STORE_A,
    name: subject,
    subject,
    subjectAr: null,
    bodyHtml: '<p>Hello</p>',
    bodyHtmlAr: null,
    localeStrategy: 'en',
    status: 'scheduled',
    scheduledAt: new Date(),
    sentAt: null,
    recipientCount: 0,
    sentCount: 0,
    failedCount: 0,
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  db.campaigns.push(row);
  return row as Record<string, any>;
}

const stepWith = (memo: Map<string, unknown>) => ({
  run: async (id: string, fn: () => Promise<any>) => {
    if (memo.has(id)) return memo.get(id);
    const v = await fn();
    memo.set(id, v === undefined ? null : JSON.parse(JSON.stringify(v)));
    return memo.get(id);
  },
  sleepUntil: async () => undefined,
});
const send = (c: { id: string }, at: Date, memo = new Map<string, unknown>()) =>
  h.handlers['campaign-send']({
    event: { data: { campaignId: c.id, storeId: STORE_A, scheduledAt: at.toISOString() } },
    step: stepWith(memo),
  });
const sweep = () => handleStuckCampaignSweep(stepWith(new Map()) as never);
const mailsOf = (subject: string) =>
  h.mail.mock.calls.filter(c => c[1].subject === subject).map(c => c[1].to as string);
const sentRows = () => db.recipients.filter(r => r.sentAt).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  process.env.CAMPAIGN_SEND_THROTTLE_MS = '0';
  h.alert.mockClear();
  reset();
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.CAMPAIGN_DAILY_SEND_CAP;
});

function reset() {
  vi.setSystemTime(START);
  callsLeft = Infinity;
  db = { stores: [], campaigns: [], recipients: [], subscribers: [], customers: [] };
  db.stores.push(storeRow(STORE_A));
  for (const e of PEOPLE) db.subscribers.push(subscriberRow(STORE_A, e));
  h.prisma = mortal(createFakePrisma(db) as never);
  h.mail.mockReset().mockImplementation(async () => {
    live();
    return { id: uuid() };
  });
  process.env.CAMPAIGN_DAILY_SEND_CAP = '100';
}

describe('a campaign whose send run was lost', () => {
  it('dies at every call: stopped, the next campaign starts, and nobody is mailed twice', async () => {
    let deaths = 0;
    let deathsWithReservation = 0;
    for (let n = 0; ; n++) {
      reset();
      const first = addCampaign('first');
      const firstAt = first.scheduledAt as Date;
      const memo = new Map<string, unknown>();
      callsLeft = n;
      const survived = await send(first, firstAt, memo).then(
        () => true,
        (e: unknown) => {
          if (!(e instanceof Died)) throw e;
          return false;
        }
      );
      callsLeft = Infinity;
      if (survived) break;
      deaths++;
      const at = `died at call ${n}`;

      vi.setSystemTime(START + 3 * HOUR);
      if (first.status !== 'sent') {
        expect(await sweep(), at).toEqual({ stopped: 1 });
        expect(first, at).toMatchObject({ status: 'draft', lastError: 'SEND_STALLED' });
      }
      if (db.recipients.some(r => r.status === 'queued')) deathsWithReservation++;

      // Room for exactly one more campaign: a reservation that is still held refuses it.
      process.env.CAMPAIGN_DAILY_SEND_CAP = String(sentRows() + PEOPLE.length);
      const second = addCampaign('second');
      await send(second, second.scheduledAt);
      expect(second.status, at).toBe('sent');
      expect(mailsOf('second').sort(), at).toEqual(PEOPLE);

      // The merchant continues the first one; afterwards the lost run wakes up.
      process.env.CAMPAIGN_DAILY_SEND_CAP = '100';
      if (first.status === 'draft') {
        const again = await requestCampaignSend(STORE_A, first.id);
        await send(first, again.scheduledAt);
      }
      await send(first, firstAt, memo);

      const got = mailsOf('first');
      expect(new Set(got).size, `${at}: ${got.join()}`).toBe(got.length);
      expect(got.length, at).toBeGreaterThanOrEqual(PEOPLE.length - 1);
      expect(
        db.recipients.filter(r => r.status === 'queued'),
        at
      ).toEqual([]);
    }
    expect(deaths).toBeGreaterThan(20);
    expect(deathsWithReservation).toBeGreaterThan(5);
  });

  it('a lost run that wakes up while the campaign waits in draft mails nobody and closes nobody', async () => {
    const c = addCampaign('first');
    const at = c.scheduledAt as Date;
    const memo = new Map<string, unknown>();
    h.mail.mockImplementationOnce(async () => {
      callsLeft = 0;
      return { id: 'm1' };
    });
    await expect(send(c, at, memo)).rejects.toBeInstanceOf(Died);
    callsLeft = Infinity;
    vi.setSystemTime(START + 3 * HOUR);
    await sweep();
    await send(c, at, memo);
    expect(mailsOf('first')).toHaveLength(1);
    expect(c.status).toBe('draft');
    expect(db.recipients.filter(r => r.status === 'queued')).toHaveLength(3);
  });

  it('leaves a running campaign, a future one and a finished one alone', async () => {
    const running = addCampaign('running');
    Object.assign(running, { status: 'sending' });
    const future = addCampaign('future');
    future.scheduledAt = new Date(START + 48 * HOUR);
    const done = addCampaign('done');
    done.status = 'sent';
    vi.setSystemTime(START + 3 * HOUR);
    running.updatedAt = new Date(Date.now() - 10 * 60_000);
    expect(await sweep()).toEqual({ stopped: 0 });
    expect([running.status, future.status, done.status]).toEqual(['sending', 'scheduled', 'sent']);
    expect(h.alert).not.toHaveBeenCalled();
  });

  it('mails from two days ago take no room in the daily limit', async () => {
    const old = addCampaign('old');
    await send(old, old.scheduledAt);
    expect(sentRows()).toBe(PEOPLE.length);
    process.env.CAMPAIGN_DAILY_SEND_CAP = String(PEOPLE.length);
    vi.setSystemTime(START + 48 * HOUR);
    const next = addCampaign('next');
    await send(next, next.scheduledAt);
    expect(next.status).toBe('sent');
    expect(mailsOf('next').sort()).toEqual(PEOPLE);
  });
});
