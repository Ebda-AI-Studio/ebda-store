/**
 * SUSPEND-TWO-HOLDS-1222 on workerd + the real platform D1 and StoreDO: an admin's suspension and a billing pause hold a store
 * independently. Paying ends only the billing pause; lifting the suspension never cancels an open bill. Every way a payment or a plan
 * reaches a store runs through its real service here; only outbound things are stood in for (alert, mail, bell, the card gateway).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import deployGate from '../../../scripts/ops/store-holds-before-deploy.sql?raw';

const out = vi.hoisted(() => ({
  alerts: [] as Array<{ title: string; body?: string }>,
  effects: [] as Array<{ kind: string; storeId: string }>,
}));
/** Runs between an admin's check of the store and the write that depends on it. */
const race = vi.hoisted(() => ({ beforeWrite: null as (() => Promise<void>) | null }));
vi.mock('../src/services/store-opening', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/store-opening')>();
  return {
    ...real,
    guardStatusChange: async (...a: Parameters<typeof real.guardStatusChange>) => {
      const guard = await real.guardStatusChange(...a);
      await race.beforeWrite?.();
      return guard;
    },
  };
});
vi.mock('../src/services/alerts.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendAlert: async (a: { title: string; body?: string }) => {
    out.alerts.push(a);
    return 'sent';
  },
}));
vi.mock('../src/services/billing/billing-notify', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/billing/billing-notify')>();
  // these two carry the store's access after a payment or a plan change; every other effect only tells somebody something
  const acts = new Set(['payment_recorded', 'plan_changed']);
  return {
    ...real,
    runBillingEffects: async (effects: Parameters<typeof real.runBillingEffects>[0]) => {
      out.effects.push(...effects);
      await real.runBillingEffects(effects.filter(x => acts.has(x.kind)));
    },
    deliverBillingEffect: async (x: { kind: string; storeId: string }) => {
      out.effects.push(x);
      return true;
    },
  };
});

/** Every clear of a shop's caches asked from outside store.service, with the status D1 held at that moment. */
const clears = vi.hoisted(() => [] as Array<{ id: string; status: string }>);
vi.mock('../src/services/store.service', async importOriginal => {
  const real = await importOriginal<typeof import('../src/services/store.service')>();
  return {
    ...real,
    bustStoreCaches: async (...a: Parameters<typeof real.bustStoreCaches>) => {
      const db = (env as unknown as { PLATFORM_DB: D1Database }).PLATFORM_DB;
      const now = await db
        .prepare('SELECT id, status FROM stores WHERE id = ?1')
        .bind(a[0])
        .first<(typeof clears)[number]>();
      if (now) clears.push(now);
      await onClear.run?.(a[0]);
      return real.bustStoreCaches(...a);
    },
  };
});
/** Runs in the middle of a cascade, right after one shop's status write. */
const onClear = vi.hoisted(() => ({ run: null as ((id: string) => Promise<void>) | null }));

/** Stores whose status copy was queued again. */
const retries = vi.hoisted(() => [] as string[]);
vi.mock('../src/lib/store-update-retry', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportAndRetryStoreUpdate: async (storeId: string) => {
    retries.push(storeId);
    return { enqueued: true };
  },
}));

import { withStore } from '@ebda/database';
import { StoreDO } from '../src/cf/store-do/store-do';
import { dumpTables } from '../src/cf/store-do/backup';
import { storeTables } from '../src/cf/store-do/tables';
import { unclassifiedTables } from '../src/cf/erasure/registry';
import { syncStoreEntitlement } from '../src/lib/repo-factory';
import { reconcileStoreDirectory } from '../src/lib/store-directory-reconcile';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { configureIdentityClient } from '../src/lib/identity-client';
import { storeUpdateMany } from '../src/lib/repo-factory';
import { redis } from '../src/services/redis.service';
import {
  StubBillingProvider,
  STUB_WEBHOOK_SECRET,
  setBillingProviderForTests,
} from '../src/services/billing';
import {
  recordManualPayment,
  restoreFromBilling,
  suspendForBilling,
  undoUnpaidPause,
} from '../src/services/billing/account.service';
import {
  handleBillingWebhook,
  runBillingCycle,
  startCheckout,
} from '../src/services/billing/subscription-billing.service';
import { changeStatusAsAdmin } from '../src/services/admin-store-status';
import { pauseForBilling } from '../src/services/store-holds';
import { planService } from '../src/services/plan.service';
import { getSuspension, type TrustDb } from '../src/services/trust-requests.service';
import { lookupStoreCached } from '../src/lib/store-directory';
import { heldByPlatform } from '../src/lib/platform-hold';
import { suspendedWriteBlock } from '../src/middleware/store-access';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: Array<{ name: string; queries: string[] }>;
  STORE_DO: { idFromName(n: string): unknown; get(id: unknown): unknown };
};
const DAY = 86_400_000;
const NOW = new Date();
const stub = new StubBillingProvider();
let seq = 0;

const run = (sql: string, ...v: unknown[]) =>
  e.PLATFORM_DB.prepare(sql)
    .bind(...v)
    .run();
/** The D1 row, and what the store's own Durable Object says: the two must never disagree about being open. */
async function row(id: string) {
  const r = (await e.PLATFORM_DB.prepare(
    'SELECT status, billing_suspended_reason AS bill, platform_suspended_reason AS hold FROM stores WHERE id = ?1'
  )
    .bind(id)
    .first<{ status: string; bill: string | null; hold: string | null }>())!;
  const copy = await withStore(id, tx =>
    tx.store.findUnique({ where: { id }, select: { status: true } })
  );
  expect(copy?.status).toBe(r.status);
  return r;
}

async function shop(o: { status?: 'active' | 'inactive'; owner?: string; age?: number } = {}) {
  const id = crypto.randomUUID();
  const subId = crypto.randomUUID();
  const owner = o.owner ?? `owner-${id}`;
  const status = o.status ?? 'active';
  await run(
    "INSERT INTO stores (id, name, slug, owner_id, plan, status, storage_backend, created_at) VALUES (?1, ?1, ?1, ?2, 'professional', ?3, 'do', ?4)",
    id,
    owner,
    status,
    NOW.getTime() - (o.age ?? 1) * DAY
  );
  const boot = await (
    e.STORE_DO.get(e.STORE_DO.idFromName(id)) as {
      bootstrapStore(storeId: string, input: string): Promise<{ ok: boolean }>;
    }
  ).bootstrapStore(
    id,
    encodeRpc({
      identity: { name: id, slug: id, ownerId: owner },
      fields: {
        name: id,
        slug: id,
        ownerId: owner,
        status,
        plan: 'professional',
        settings: { currency: 'EGP' },
        theme: {},
        layoutSettings: {},
        domainStatus: 'active',
      },
      vat: { id: crypto.randomUUID(), name: 'VAT', nameAr: 'ضريبة', rate: 1400 },
      cod: { id: crypto.randomUUID(), name: 'COD', nameAr: 'الدفع', currency: 'EGP' },
    })
  );
  expect(boot.ok).toBe(true);
  await run(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_method, billing_interval, current_period_end, next_retry_at)
     VALUES (?1, ?2, 'growth', 'past_due', 'instapay', 'monthly', ?3, ?4)`,
    subId,
    id,
    NOW.getTime() - 10 * DAY,
    NOW.getTime() - 7 * DAY
  );
  return { id, subId, owner };
}

const admin = { userId: 'admin-1' };
const suspend = (storeId: string, reason = 'Selling copies') =>
  changeStatusAsAdmin({ storeId, status: 'suspended', reason, actor: admin });
const lift = (storeId: string) => changeStatusAsAdmin({ storeId, status: 'active', actor: admin });
/** What the previous release writes: it knows the status and the billing reason only. */
const oldRelease = (
  storeId: string,
  data: { status: 'active' | 'inactive' | 'suspended'; billingSuspendedReason?: string | null }
) => withStore(storeId, tx => storeUpdateMany(tx, { where: { id: storeId }, data }));

/** A store the previous release paused for its bill two days ago: no hold column written. */
async function pausedBefore(id: string) {
  await oldRelease(id, { status: 'suspended', billingSuspendedReason: 'unpaid' });
  await run(
    'UPDATE stores SET billing_suspended_at = ?1 WHERE id = ?2',
    NOW.getTime() - 2 * DAY,
    id
  );
}
/** What the platform database can hold about a person's decision, `days` from now. */
async function record(id: string, what: 'note' | 'suspended' | 'active', days: number) {
  const at = NOW.getTime() + days * DAY;
  if (what === 'note')
    return run(
      "INSERT INTO trust_requests (id, kind, store_id, user_id, created_at, updated_at) VALUES (?1, 'suspension', ?2, 'admin-1', ?3, ?3)",
      crypto.randomUUID(),
      id,
      at
    );
  return run(
    "INSERT INTO platform_audit_log (id, action, target_type, target_id, meta, created_at) VALUES (?1, 'store.status.updated', 'store', ?2, ?3, ?4)",
    crypto.randomUUID(),
    id,
    JSON.stringify({ details: { newStatus: what } }),
    at
  );
}
async function mark() {
  const marking = e.TEST_PLATFORM_MIGRATIONS.find(m => m.name.startsWith('0032_'))!;
  for (const q of marking.queries) await run(q);
}
type Plan = 'growth' | 'business';
const priceOf = (code: Plan) => DEFAULT_PLAN_SEEDS.find(p => p.code === code)!.priceMonthlyMinor!;

const pay = (storeId: string, method: 'instapay' | 'bank', planCode: Plan = 'growth') =>
  recordManualPayment({
    storeId,
    planCode,
    interval: 'monthly',
    amountMinor: priceOf(planCode),
    method,
    reference: String(700_000_000_000 + ++seq * 7919),
    paidAt: NOW,
    actorId: admin.userId,
    now: NOW,
  });
async function payByCard(storeId: string, planCode: Plan = 'growth') {
  const { billingEventId } = await startCheckout({ storeId, planCode, provider: stub });
  const event = await e.PLATFORM_DB.prepare(
    'SELECT amount_minor AS amount FROM billing_events WHERE id = ?1'
  )
    .bind(billingEventId)
    .first<{ amount: number }>();
  const { rawBody, headers } = StubBillingProvider.signedWebhook(
    {
      id: `evt_${billingEventId}`,
      type: 'charge.succeeded',
      merchantOrderId: billingEventId,
      chargeId: `ch_${billingEventId}`,
      amountMinor: event!.amount,
      token: 'tok_ok',
      last4: '4242',
      brand: 'visa',
    },
    STUB_WEBHOOK_SECRET
  );
  await handleBillingWebhook('stub', rawBody, headers);
}

/** Every way money or a plan reaches a store whose bill was open. */
const WAYS: Array<[string, (storeId: string) => Promise<unknown>]> = [
  ['a card payment (gateway webhook)', payByCard],
  ['an InstaPay payment we approve', id => pay(id, 'instapay')],
  ['a bank transfer we record', id => pay(id, 'bank')],
  ['a paid plan an admin assigns', id => planService.assignPlan(id, { planCode: 'growth' })],
  ['the free plan', id => planService.assignPlan(id, { planCode: 'free' })],
];
const subStatus = async (id: string) =>
  (await e.PLATFORM_DB.prepare('SELECT status FROM store_subscriptions WHERE store_id = ?1')
    .bind(id)
    .first<{ status: string }>())!.status;
const cycle = (subId: string) => runBillingCycle(NOW, stub, { subscriptionIds: [subId] });

describe('a store held by us and by its bill (platform D1 + StoreDO)', () => {
  beforeAll(async () => {
    process.env.BILLING_TRIAL_CARD_MODE = 'card_on_file';
    setCfBindings(e as unknown as CfBindings);
    setBillingProviderForTests(stub);
    configureIdentityClient({
      getAccountState: async (id: string) => ({ id, email: 'owner@example.test', firstName: 'T' }),
      getAccountsBrief: async (ids: string[]) =>
        ids.map(id => ({ id, email: 'owner@example.test' })),
    } as never);
    await redis.connect();
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await run(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
        `plan-${p.code}`,
        p.code,
        p.nameEn,
        p.nameAr,
        p.featureTier,
        JSON.stringify(p.limits),
        p.priceMonthlyMinor,
        p.priceYearlyMinor
      );
    for (const fam of ['billing', 'payments', 'platform', 'access'])
      await run(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')',
        `c-${fam}`,
        `platform_cutover.${fam}`
      );
  });
  beforeEach(() => {
    out.alerts.length = 0;
    out.effects.length = 0;
    stub.reset();
  });

  describe.each(WAYS)('%s', (_way, settle) => {
    it('opens a store that only its bill had closed', async () => {
      const { id } = await shop();
      await suspendForBilling(id, 'unpaid', NOW);
      expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
      await settle(id);
      expect(await subStatus(id)).toBe('active');
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
    });

    it('never opens a store we suspended, whichever came first', async () => {
      const billFirst = await shop();
      await suspendForBilling(billFirst.id, 'unpaid', NOW);
      await suspend(billFirst.id);
      const holdFirst = await shop();
      await suspend(holdFirst.id);
      await suspendForBilling(holdFirst.id, 'unpaid', NOW);
      for (const { id } of [billFirst, holdFirst]) {
        expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: 'admin' });
        out.alerts.length = 0;
        out.effects.length = 0;
        await settle(id);
        expect(await subStatus(id)).toBe('active'); // the payment itself counts
        expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
        expect(out.effects.map(x => x.kind)).not.toContain('store_restored');
        const told = out.alerts.filter(a => a.title.includes('stays suspended'));
        expect(told).toHaveLength(1);
        expect(JSON.stringify(told)).not.toContain('@');
        // and then we lift it: nothing else is left
        await lift(id);
        expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
      }
    });
  });

  it('the plan job closes an unpaid store, writes the bill on a held one, and opens neither when it runs again', async () => {
    const open = await shop();
    const held = await shop();
    await suspend(held.id);
    for (let i = 0; i < 2; i++) {
      await cycle(open.subId);
      await cycle(held.subId);
      expect(await row(open.id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
      expect(await row(held.id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: 'admin' });
    }
  });

  it('a running add-on does not reopen a store whose plan went unpaid; the plan payment does', async () => {
    const { id, subId } = await shop();
    const paid = crypto.randomUUID();
    // the add-on term as addon-grant.ts records it: the paid row and its zero-amount marker, both ending after today
    for (const [eventId, planCode, amount, related] of [
      [paid, 'addon:ai-pack', 9_900, null],
      [crypto.randomUUID(), 'addon-grant:ai-pack', 0, paid],
    ] as const)
      await run(
        `INSERT INTO billing_events (id, store_id, type, plan_code, amount_minor, provider, idempotency_key, status, for_period_end, related_event_id)
         VALUES (?1, ?2, 'upgrade', ?3, ?4, 'instapay', ?1, 'succeeded', ?5, ?6)`,
        eventId,
        id,
        planCode,
        amount,
        NOW.getTime() + 20 * DAY,
        related
      );
    await cycle(subId);
    expect(await subStatus(id)).toBe('canceled');
    expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
    await pay(id, 'instapay');
    expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
  });

  it('a bigger plan opens the extra store its limit had closed, and not the extra store we suspended', async () => {
    const main = await shop({ age: 9 });
    const extra = await shop({ owner: main.owner, age: 5 });
    const held = await shop({ owner: main.owner, age: 4 });
    await suspend(held.id);
    await planService.assignPlan(main.id, { planCode: 'growth' });
    expect((await row(extra.id)).bill).toBe('over_store_limit');
    expect(await row(held.id)).toEqual({
      status: 'suspended',
      bill: 'over_store_limit',
      hold: 'admin',
    });
    await planService.assignPlan(main.id, { planCode: 'business' });
    expect(await row(extra.id)).toEqual({ status: 'active', bill: null, hold: null });
    expect(await row(held.id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
  });

  it('a pause taken back because a receipt arrived leaves our suspension', async () => {
    const { id } = await shop();
    await suspend(id);
    await suspendForBilling(id, 'unpaid', NOW);
    await undoUnpaidPause(id);
    expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
  });

  it('lifting our suspension keeps the open bill: the store stays paused for it, and paying then opens it', async () => {
    const { id } = await shop();
    await suspend(id);
    await suspendForBilling(id, 'unpaid', NOW);
    const store = await lift(id);
    expect(store).toMatchObject({ status: 'suspended', billingSuspendedReason: 'unpaid' });
    expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
    await pay(id, 'instapay');
    expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
  });

  it('an admin may open a store only its bill had closed, and billing can close it again', async () => {
    const { id } = await shop();
    await suspendForBilling(id, 'unpaid', NOW);
    await lift(id);
    expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
    expect(await suspendForBilling(id, 'unpaid', NOW)).toBe(true);
    expect((await row(id)).status).toBe('suspended');
  });

  it('suspended while closed, then paid: it stays closed, and lifting the suspension gives back a closed store', async () => {
    const { id } = await shop({ status: 'inactive' });
    await suspend(id);
    expect(await suspendForBilling(id, 'unpaid', NOW)).toBe(false); // it was not trading: no bill may reopen it later
    await pay(id, 'instapay');
    expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
    await lift(id);
    expect(await row(id)).toEqual({ status: 'inactive', bill: null, hold: null });
  });

  it('an admin closes a store that both had suspended: a payment does not open it', async () => {
    const { id } = await shop();
    await suspendForBilling(id, 'unpaid', NOW);
    await suspend(id);
    await changeStatusAsAdmin({ storeId: id, status: 'inactive', actor: admin });
    expect(await row(id)).toEqual({ status: 'inactive', bill: null, hold: null });
    await pay(id, 'instapay');
    expect((await row(id)).status).toBe('inactive');
  });

  it('closed by its merchant while we suspend it: the retry notes that, so nothing publishes it later', async () => {
    const { id } = await shop();
    race.beforeWrite = async () => {
      race.beforeWrite = null;
      await oldRelease(id, { status: 'inactive' });
    };
    await suspend(id);
    expect(race.beforeWrite).toBeNull();
    expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
    expect(await suspendForBilling(id, 'unpaid', NOW)).toBe(false);
    await lift(id);
    expect((await row(id)).status).toBe('inactive');
  });

  it('a payment and an admin at the same moment: the store is open only if the hold is gone', async () => {
    for (let i = 0; i < 5; i++) {
      const { id } = await shop();
      await suspendForBilling(id, 'unpaid', NOW);
      await Promise.all([suspend(id), restoreFromBilling(id, 'unpaid')]);
      expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
      await suspendForBilling(id, 'unpaid', NOW);
      await Promise.all([lift(id), restoreFromBilling(id, 'unpaid')]);
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
    }
  });

  it('the merchant of a held store reads our reason, not the bill, so an appeal stays possible', async () => {
    const { id } = await shop();
    await suspendForBilling(id, 'unpaid', NOW);
    await suspend(id, 'Selling copies');
    const seen = await withStore(id, tx => getSuspension(tx as unknown as TrustDb, id));
    expect(seen).toMatchObject({ suspended: true, kind: 'policy', reason: 'Selling copies' });
  });

  // All three admin routes suspend through changeStatusAsAdmin, so the note other code reads is written whichever one is used.
  it('bill first, then our suspension: a note is written, and paying does not reopen the store', async () => {
    const { id } = await shop();
    await suspendForBilling(id, 'unpaid', NOW);
    await suspend(id, 'Selling copies');
    const note = await e.PLATFORM_DB.prepare(
      "SELECT message FROM trust_requests WHERE store_id = ?1 AND kind = 'suspension'"
    )
      .bind(id)
      .first<{ message: string }>();
    expect(note?.message).toBe('Selling copies');
    await pay(id, 'instapay');
    expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
  });

  it('a suspension without a reason is refused and changes nothing', async () => {
    const { id } = await shop();
    await expect(
      changeStatusAsAdmin({ storeId: id, status: 'suspended', actor: admin })
    ).rejects.toMatchObject({ statusCode: 400, code: 'SUSPENSION_REASON_REQUIRED' });
    expect((await row(id)).status).toBe('active');
  });

  /** Every write to the store's own object fails while `step` runs; D1 keeps working. */
  async function withCopyDown(step: () => Promise<unknown>) {
    const down = vi
      .spyOn(StoreDO.prototype, 'applySettings')
      .mockRejectedValue(new Error('object unreachable'));
    retries.length = 0;
    try {
      await step();
    } finally {
      down.mockRestore();
    }
  }
  const inD1 = (id: string) =>
    e.PLATFORM_DB.prepare(
      'SELECT status, billing_suspended_reason AS bill, platform_suspended_reason AS hold FROM stores WHERE id = ?1'
    )
      .bind(id)
      .first();

  it.each(WAYS)(
    'the store copy fails while %s is confirmed: it opens all the same, and never counts as our suspension',
    async (_way, settle) => {
      const { id } = await shop();
      await suspendForBilling(id, 'unpaid', NOW);
      clears.length = 0;
      await withCopyDown(() => settle(id));
      expect(await inD1(id)).toEqual({ status: 'active', bill: null, hold: null });
      expect(clears.filter(c => c.id === id).map(c => c.status)).toContain('active');
      expect(retries).toContain(id);
      await syncStoreEntitlement(id); // what the queued retry runs, with no person involved
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null }); // row() compares the copy too
    }
  );

  it.each(WAYS)(
    'the hourly repair runs before the queued retry, after %s with the copy failed: the store stays open',
    async (_way, settle) => {
      const { id } = await shop();
      await suspendForBilling(id, 'unpaid', NOW);
      await withCopyDown(() => settle(id));
      await reconcileStoreDirectory();
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null }); // D1 untouched, the copy healed
      const copy = await withStore(id, tx =>
        tx.store.findUnique({
          where: { id },
          select: { billingSuspendedReason: true, platformSuspendedReason: true },
        })
      );
      expect(copy?.billingSuspendedReason ?? null).toBeNull();
      expect(copy?.platformSuspendedReason ?? null).toBeNull();
      await syncStoreEntitlement(id);
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
    }
  );

  it('the hourly repair leaves a bill pause as a bill pause when its copy still says open', async () => {
    const { id } = await shop();
    await withCopyDown(() => suspendForBilling(id, 'unpaid', NOW));
    await reconcileStoreDirectory();
    expect(await inD1(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
    await row(id); // and the copy is closed now, not only reported
  });

  it('a status copy that arrives late, with an older revision, changes nothing', async () => {
    const { id } = await shop();
    const revision = async () =>
      (await e.PLATFORM_DB.prepare('SELECT status_revision AS n FROM stores WHERE id = ?1')
        .bind(id)
        .first<{ n: number }>())!.n;
    expect(await revision()).toBe(0); // a store from before: neither side has counted yet
    await suspendForBilling(id, 'unpaid', NOW);
    const paused = await revision();
    await restoreFromBilling(id, 'unpaid');
    expect(await revision()).toBeGreaterThan(paused);
    const object = e.STORE_DO.get(e.STORE_DO.idFromName(id)) as {
      applySettings(storeId: string, fields: string): Promise<{ ok: boolean }>;
    };
    const late = encodeRpc({ status: 'suspended', statusRevision: paused });
    expect((await object.applySettings(id, late)).ok).toBe(true);
    expect((await row(id)).status).toBe('active'); // `row` also reads the copy
  });

  it('a store object that has noted a revision can still be backed up and erased', async () => {
    const { id } = await shop();
    await suspendForBilling(id, 'unpaid', NOW); // the first key-value write of the object
    const object = e.STORE_DO.get(e.STORE_DO.idFromName(id));
    await runInDurableObject(object as never, (_instance, state) => {
      const sql = state.storage.sql as never;
      const tables = storeTables(sql);
      expect(tables.filter(t => /cf_kv/i.test(t))).toEqual([]);
      expect(unclassifiedTables(tables)).toEqual([]); // the erasure check
      expect(Object.keys(dumpTables(sql)).sort()).toEqual([...tables].sort()); // the backup read
    });
  });

  it('a payment in the middle of a repeated run opens the shops that run goes on to close', async () => {
    const parent = await shop({ age: 5 });
    const first = await shop({ owner: parent.owner, age: 3 });
    const second = await shop({ owner: parent.owner, age: 1 });
    await pauseForBilling(parent.id, 'unpaid', NOW); // an earlier run stopped here
    onClear.run = async id => {
      if (id !== first.id && id !== second.id) return;
      onClear.run = null;
      await pay(parent.id, 'instapay', 'business');
    };
    clears.length = 0;
    await cycle(parent.subId);
    onClear.run = null;
    for (const s of [parent, first, second]) expect((await row(s.id)).status).toBe('active');
    // one of the two was never written: the run saw the payment before it got there
    const closed = clears.filter(c => c.status === 'suspended' && c.id !== parent.id);
    expect(new Set(closed.map(c => c.id)).size).toBe(1);
  });

  it('a payment between the read of the shops and a close leaves that shop open, with no step after the run', async () => {
    const parent = await shop({ age: 5 });
    const first = await shop({ owner: parent.owner, age: 3 });
    const second = await shop({ owner: parent.owner, age: 1 });
    await pauseForBilling(parent.id, 'unpaid', NOW);
    onClear.run = async id => {
      if (id !== first.id && id !== second.id) return;
      onClear.run = null;
      await pay(parent.id, 'instapay', 'business');
    };
    // the cascade alone: a run that stops right after it reopens nothing
    await suspendForBilling(parent.id, 'unpaid', NOW);
    onClear.run = null;
    for (const s of [parent, first, second]) expect((await row(s.id)).status).toBe('active');
  });

  it('a repeat finishes the covered shops a stopped run left open', async () => {
    const parent = await shop({ age: 5 });
    const child = await shop({ owner: parent.owner, age: 1 });
    await pauseForBilling(parent.id, 'unpaid', NOW); // the run stopped here
    expect((await row(child.id)).status).toBe('active');
    expect(await suspendForBilling(parent.id, 'unpaid', NOW)).toBe(false);
    expect(await row(child.id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
  });

  it('the store copy fails while we suspend: the suspension stands and the copy is retried', async () => {
    const { id } = await shop();
    await withCopyDown(() => suspend(id));
    expect(await inD1(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
    expect(retries).toContain(id);
    await syncStoreEntitlement(id);
    expect((await row(id)).hold).toBe('admin');
  });

  // store-writes-purge-lookup exempts the holds writer: its caller clears the shop's caches. Proof for the billing caller.
  it('every change billing makes clears the shop cache, after the write is in', async () => {
    const { id } = await shop();
    const after = async (step: () => Promise<unknown>) => {
      clears.length = 0;
      await step();
      return clears.filter(c => c.id === id).map(c => c.status);
    };
    expect(await after(() => suspendForBilling(id, 'unpaid', NOW))).toEqual(['suspended']);
    // nothing changes, nothing is cleared: a second run, and the end of a pause that is not on the row
    expect(await after(() => suspendForBilling(id, 'unpaid', NOW))).toEqual([]);
    expect(await after(() => restoreFromBilling(id, 'over_store_limit'))).toEqual([]);
    expect(await after(() => restoreFromBilling(id, 'unpaid'))).toEqual(['active']);
    await suspendForBilling(id, 'unpaid', NOW);
    expect(await after(() => undoUnpaidPause(id))).toEqual(['active']);

    // held by us: it stays suspended, and the cache is still cleared because the bill left the row
    await suspendForBilling(id, 'unpaid', NOW);
    await suspend(id);
    expect(await after(() => restoreFromBilling(id, 'unpaid'))).toEqual(['suspended']);
    await suspendForBilling(id, 'unpaid', NOW);
    expect(await after(() => undoUnpaidPause(id))).toEqual(['suspended']);
  });

  // ...and for the admin caller (StoreService.setStatus), read through the cached lookup the storefront uses.
  it('an admin suspending and lifting is seen by the cached shop lookup at once', async () => {
    const { id } = await shop();
    expect((await lookupStoreCached({ id }, ['active']))?.id).toBe(id);
    await suspend(id);
    expect(await lookupStoreCached({ id }, ['active'])).toBeNull();
    await lift(id);
    expect((await lookupStoreCached({ id }, ['active']))?.id).toBe(id);
  });

  describe('rows the previous release wrote between the migration and the deploy', () => {
    it('suspended by an admin, no reason anywhere: held, also after a bill and its payment', async () => {
      const { id } = await shop();
      await oldRelease(id, { status: 'suspended' });
      expect(await restoreFromBilling(id, 'unpaid')).toBe(false);
      await suspendForBilling(id, 'unpaid', NOW);
      // `admin`: only an admin suspends without writing a bill
      expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: 'admin' });
      await pay(id, 'instapay');
      expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
    });

    it('a marked store it opened again is open: the old mark holds nothing, and the next bill is an ordinary pause', async () => {
      const { id } = await shop();
      await suspend(id);
      await oldRelease(id, { status: 'active' });
      await suspendForBilling(id, 'unpaid', NOW);
      expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
      await pay(id, 'instapay');
      expect((await row(id)).status).toBe('active');
    });

    it('an open store with a bill it forgot to clear can still be paused', async () => {
      const { id } = await shop();
      await suspendForBilling(id, 'unpaid', NOW);
      await oldRelease(id, { status: 'active' }); // an admin's "Reinstate" on the previous release
      expect(await suspendForBilling(id, 'unpaid', NOW)).toBe(true);
      expect(await row(id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
    });

    it('paused for its bill after the marking: an ordinary pause, paying opens it', async () => {
      const { id } = await shop();
      await oldRelease(id, { status: 'suspended', billingSuspendedReason: 'unpaid' });
      await pay(id, 'instapay');
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
    });
  });

  it('the marking (0032) holds a store with no bill, leaves a bill alone without a record, and can run twice', async () => {
    const billed = await shop();
    const plain = await shop();
    const open = await shop();
    await pausedBefore(billed.id);
    await oldRelease(plain.id, { status: 'suspended' });
    for (let i = 0; i < 2; i++) {
      await mark();
      expect(await row(billed.id)).toEqual({ status: 'suspended', bill: 'unpaid', hold: null });
      expect(await row(plain.id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
      expect(await row(open.id)).toEqual({ status: 'active', bill: null, hold: null });
    }
  });

  it.each([
    ['a suspension note after the pause', [['note', -1]], 'admin'],
    ['an admin suspension in the audit log after the pause', [['suspended', -1]], 'admin'],
    ['a note from an episode before this pause', [['note', -5]], null],
    [
      'a note and then a reactivation',
      [
        ['note', -1.5],
        ['active', -1],
      ],
      null,
    ],
    [
      'an audit suspension and then a reactivation',
      [
        ['suspended', -1.5],
        ['active', -1],
      ],
      null,
    ],
  ] as const)('paused for a bill before the marking, %s', async (_n, records, hold) => {
    const { id } = await shop();
    await pausedBefore(id);
    for (const [what, days] of records) await record(id, what, days);
    // the deploy gate's two lists, before the marking: 2 = opens by paying, 3 = will be marked as ours
    const [, opens, held] = deployGate
      .replace(/^--.*$/gm, '')
      .split(';')
      .filter(q => q.trim());
    const listed = async (q: string) =>
      (await e.PLATFORM_DB.prepare(q).all<{ id: string }>()).results.some(r => r.id === id);
    expect([await listed(opens!), await listed(held!)]).toEqual([!hold, !!hold]);
    await mark();
    expect((await row(id)).hold).toBe(hold);
  });

  describe.each(WAYS)('paused before the marking, then %s', (_way, settle) => {
    it('opens at once when only its bill had closed it: the shop, the cached answer and the message', async () => {
      const { id } = await shop();
      await pausedBefore(id);
      await mark();
      expect(await lookupStoreCached({ id }, ['active'])).toBeNull();
      out.effects.length = 0;
      await settle(id);
      expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
      expect((await lookupStoreCached({ id }, ['active']))?.id).toBe(id);
      expect(out.effects.filter(x => x.storeId === id).map(x => x.kind)).toContain(
        'store_restored'
      );
    });

    it('stays closed when our record says we suspended it', async () => {
      const { id } = await shop();
      await pausedBefore(id);
      await record(id, 'note', -1);
      await mark();
      await settle(id);
      expect(await row(id)).toEqual({ status: 'suspended', bill: null, hold: 'admin' });
      expect(await lookupStoreCached({ id }, ['active'])).toBeNull();
    });
  });

  it('held first, billed later: the owner cannot delete the store (the row #1693 must read)', async () => {
    const { id } = await shop();
    await suspend(id);
    await suspendForBilling(id, 'unpaid', NOW);
    const r = await row(id);
    const store = {
      status: r.status,
      billingSuspendedReason: r.bill,
      platformSuspendedReason: r.hold,
    };
    expect(heldByPlatform(store)).toBe(true);
    expect(
      suspendedWriteBlock(store, 'store_admin', 'DELETE', `/api/v1/stores/${id}`)
    ).toMatchObject({ statusCode: 403, code: 'STORE_SUSPENDED' });
  });

  it.each(['card', 'instapay'] as const)(
    'a %s payment opens the second shop that went down with the first',
    async method => {
      const main = await shop({ age: 9 });
      const extra = await shop({ owner: main.owner, age: 5 });
      await run("UPDATE store_subscriptions SET plan_code = 'business' WHERE id = ?1", main.subId);
      await pausedBefore(main.id);
      await pausedBefore(extra.id);
      await mark();
      if (method === 'card') await payByCard(main.id, 'business');
      else await pay(main.id, 'instapay', 'business');
      for (const { id } of [main, extra])
        expect(await row(id)).toEqual({ status: 'active', bill: null, hold: null });
    }
  );
});
