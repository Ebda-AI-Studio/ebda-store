/**
 * NEON-ZERO-1 N-10a money paths on the D1 branch: webhook claim, settle lease, manual payment batch, grants batch.
 */
import { PLATFORM_MIGRATION_SQL } from '../helpers/platform-migrations';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: vi.fn(async () => undefined),
}));
const bustMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../apps/api/src/services/store.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  bustStoreCachesById: bustMock,
}));
// Ebda VAT off: the InstaPay quote (chooseInstapayPlan -> chargeFor) reads the platform VAT setting, which is not one of this
// rig's routed models; the setting read itself is stood in for, as in platform-manual-payment-d1.test.ts
vi.mock('../../apps/api/src/services/platform-vat.service', async importOriginal => {
  const shared = await import('@ebda/shared');
  return {
    ...(await importOriginal<object>()),
    getPlatformVat: async () => ({ ...shared.DEFAULT_PLATFORM_VAT }),
  };
});
const storeUpdateMock = vi.hoisted(() => vi.fn(async () => ({})));
const captured = vi.hoisted(() => ({
  guard: undefined as undefined | ((m: string, o: string) => void),
  // the D1 `Store` record is not in the platform schema this rig loads: when set, `store.findUnique` answers an ownerless store
  stubStore: false,
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: storeUpdateMock,
}));
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  return {
    ...real,
    setRoutedModelGuard: (fn: (m: string, o: string) => void) => {
      captured.guard = fn;
      real.setRoutedModelGuard(fn);
    },
    withStore: (_id: string, fn: (tx: unknown) => unknown) =>
      fn(
        captured.stubStore
          ? new Proxy(real.prisma, {
              get: (t, prop) =>
                prop === 'store'
                  ? { findUnique: async () => ({ ownerId: null, billingSuspendedReason: null }) }
                  : (t as never)[prop],
            })
          : real.prisma
      ),
    currentStoreId: () => '11111111-1111-4111-8111-111111111111',
  };
});

import { prisma, setModelWriteObserver } from '@ebda/database';
import { clearCfBindings, setCfBindings } from '../../apps/api/src/cf/bindings';
import {
  cutoverKey,
  freezeKey,
  platformFamilyOnD1,
  platformFamilyOnD1ForWrite,
  resetCutoverCache,
} from '../../apps/api/src/services/platform/cutover';
import { sendAlert } from '../../apps/api/src/services/alerts.service';
import { reconcilePlanTiers } from '../../apps/api/src/services/billing/subscription-billing.service';
import { registerPlatformRouter } from '../../apps/api/src/services/platform/router';
import { chooseInstapayPlan } from '../../apps/api/src/services/billing/account.service';
import {
  applyGrantsBatchD1,
  commitManualPaymentD1,
  planTierDriftD1,
} from '../../apps/api/src/services/platform/billing-d1';
import { setBillingProviderForTests } from '../../apps/api/src/services/billing';
import {
  handleBillingWebhook,
  processDeferredBillingWebhooks,
  applyWebhookEvent,
  expireStaleCheckouts,
  settleInTx,
  listHeldBillingWebhooks,
  resolveHeldBillingWebhook,
  sweepStuckCharges,
  maySettle,
} from '../../apps/api/src/services/billing/subscription-billing.service';

const MIG = PLATFORM_MIGRATION_SQL;

const STORE = '11111111-1111-4111-8111-111111111111';
const STORE2 = '22222222-2222-4222-8222-222222222222';

const EV = '33333333-3333-4333-8333-333333333333';

function rig() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(MIG);
  const stmt = (sql: string, v: unknown[]) => {
    if (/^\s*(select|with)/i.test(sql) || /returning/i.test(sql))
      return { results: db.prepare(sql).all(...(v as never[])) as never[], meta: { changes: 0 } };
    return {
      results: [],
      meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) },
    };
  };
  const prep = (sql: string) => ({
    bind: (...v: unknown[]) => ({
      all: async () => (await Promise.resolve(), stmt(sql, v)),
      run: async () => (await Promise.resolve(), stmt(sql, v)),
      first: async () => (await Promise.resolve(), (stmt(sql, v).results[0] ?? null) as never),
      __run: () => stmt(sql, v),
    }),
  });
  const d1 = {
    prepare: prep,
    // atomic: roll everything back if a statement throws (D1 batch semantics)
    batch: async (list: Array<{ __run: () => { meta: { changes: number } } }>) => {
      db.exec('BEGIN');
      try {
        const out = list.map(s => s.__run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  db.prepare(`INSERT INTO stores (id, name, slug, owner_id) VALUES (?, 's', 's', 'o')`).run(STORE);
  for (const [code, tier] of [
    ['free', 'free'],
    ['growth', 'professional'],
    ['basic', 'starter'],
  ] as const)
    db.prepare(
      `INSERT INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?, ?, ?, ?, ?, '{}', 1000, 10000)`
    ).run(`p-${code}`, code, code, code, tier);
  db.prepare(`INSERT INTO system_settings (id, key, value) VALUES ('c', ?, '{}')`).run(
    cutoverKey('billing')
  );
  setCfBindings({ PLATFORM_DB: d1 } as never);
  return db;
}

beforeEach(() => {
  resetCutoverCache();
  clearCfBindings();
  registerPlatformRouter();
  storeUpdateMock.mockReset();
  storeUpdateMock.mockResolvedValue({});
});

const ledger = (db: DatabaseSync, over: Record<string, unknown> = {}) => {
  const row = {
    id: EV,
    store_id: STORE,
    type: 'checkout',
    plan_code: 'basic',
    billing_interval: 'monthly',
    amount_minor: 1000,
    provider: 'stub',
    idempotency_key: `k-${EV}`,
    status: 'pending',
    ...over,
  };
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO billing_events (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
  ).run(...(Object.values(row) as never[]));
};
const hook = (kind = 'charge.succeeded') =>
  ({
    kind,
    eventId: 'wh-1',
    merchantOrderId: EV,
    providerRef: 'ref-1',
    // #627: a success carries its amount and currency (the ledger row bills 1000 EGP)
    amountMinor: 1000,
    currency: 'EGP',
    occurredAt: new Date(),
    failureReason: undefined,
    raw: {},
    customerRef: undefined,
    card: undefined,
  }) as never;

describe('webhook dedupe claim (a throw after the claim must not turn the retry into a replay)', () => {
  it('throw -> claim released -> retry applies -> a third delivery is a replay', async () => {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES ('s1', ?, 'free', 'active')`
    ).run(STORE);
    ledger(db);
    storeUpdateMock.mockRejectedValueOnce(new Error('postgres down'));
    await expect(applyWebhookEvent('stub', hook())).rejects.toThrow('postgres down');
    expect(db.prepare('SELECT COUNT(*) n FROM billing_webhook_events').get()).toEqual({ n: 0 });
    expect(
      db.prepare('SELECT status, failure_reason f FROM billing_events WHERE id = ?').get(EV)
    ).toEqual({ status: 'pending', f: null });
    expect(db.prepare('SELECT plan_code p FROM store_subscriptions').get()).toEqual({ p: 'free' }); // nothing half-applied

    const second = await applyWebhookEvent('stub', hook());
    expect(second).toMatchObject({ duplicate: false, outcome: 'processed' });
    expect(db.prepare('SELECT status FROM billing_events WHERE id = ?').get(EV)).toEqual({
      status: 'succeeded',
    });
    expect(db.prepare('SELECT plan_code p, status s FROM store_subscriptions').get()).toEqual({
      p: 'basic',
      s: 'active',
    });
    expect(db.prepare('SELECT outcome FROM billing_webhook_events').get()).toEqual({
      outcome: 'processed',
    });

    expect(await applyWebhookEvent('stub', hook())).toMatchObject({
      duplicate: true,
      detail: 'replay',
    });
  });

  it('a fresh in-flight claim answers a retryable 503; a stale one is taken over', async () => {
    const db = rig();
    ledger(db);
    db.prepare(
      `INSERT INTO billing_webhook_events (id, provider, event_id, event_type, outcome, received_at) VALUES ('w', 'stub', 'wh-1', 'charge.succeeded', 'processing', ?)`
    ).run(Date.now());
    await expect(applyWebhookEvent('stub', hook())).rejects.toMatchObject({
      statusCode: 503,
      code: 'WEBHOOK_IN_FLIGHT',
    });
    db.prepare(`UPDATE billing_webhook_events SET received_at = ?`).run(Date.now() - 600_000);
    expect(await applyWebhookEvent('stub', hook())).toMatchObject({ outcome: 'processed' });
  });
});

describe('BILLING-INTERVAL-PENDING-1: a settled card payment drops the InstaPay interval pick', () => {
  const pendingOf = (db: DatabaseSync) =>
    db
      .prepare('SELECT billing_interval i, pending_billing_interval p FROM store_subscriptions')
      .get() as {
      i: string;
      p: string | null;
    };
  it('a card renewal at the stored interval clears pending_billing_interval', async () => {
    const db = rig();
    const end = Date.now() + 86_400_000;
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, pending_billing_interval, current_period_start, current_period_end) VALUES ('s1', ?, 'basic', 'active', 'yearly', 'monthly', ?, ?)`
    ).run(STORE, Date.now() - 364 * 86_400_000, end);
    ledger(db, { type: 'renewal', billing_interval: 'yearly', for_period_end: end });
    await settleInTx(
      prisma as never,
      EV,
      { status: 'succeeded', providerRef: 'r', amountSource: 'charge_request' } as never,
      new Date(),
      []
    );
    expect(pendingOf(db)).toEqual({ i: 'yearly', p: null });
  });
  it('a dunning downgrade to free (past_due -> canceled) clears it', async () => {
    const db = rig();
    const end = Date.now() - 86_400_000;
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, pending_billing_interval, current_period_start, current_period_end) VALUES ('s1', ?, 'basic', 'past_due', 'yearly', 'monthly', ?, ?)`
    ).run(STORE, end - 364 * 86_400_000, end);
    ledger(db, { type: 'renewal', billing_interval: 'yearly', for_period_end: end, attempt: 2 });
    await settleInTx(
      prisma as never,
      EV,
      { status: 'failed', providerRef: 'r', failureReason: 'declined' } as never,
      new Date(),
      []
    );
    expect(
      db.prepare('SELECT status s, pending_billing_interval p FROM store_subscriptions').get()
    ).toEqual({ s: 'canceled', p: null });
  });
  it('saving a card (card_setup) clears it: a card store renews at its stored interval', async () => {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, pending_billing_interval, current_period_start, current_period_end) VALUES ('s1', ?, 'basic', 'active', 'yearly', 'monthly', ?, ?)`
    ).run(STORE, Date.now() - 1000, Date.now() + 86_400_000);
    ledger(db, { type: 'card_setup', amount_minor: 0 });
    await settleInTx(
      prisma as never,
      EV,
      { status: 'succeeded', providerRef: 'r', cardToken: 'tok_1', cardLast4: '4242' } as never,
      new Date(),
      []
    );
    expect(pendingOf(db)).toEqual({ i: 'yearly', p: null });
  });
});

describe('BILLING-INTERVAL-PENDING-1: an InstaPay interval pick on an active store (D1 subscription)', () => {
  const YEAR = 365 * 86_400_000;
  beforeEach(() => {
    captured.stubStore = true;
    vi.stubEnv('EBDA_INSTAPAY_HANDLE', 'ebda@instapay');
    return () => {
      captured.stubStore = false;
      vi.unstubAllEnvs();
    };
  });
  const subRow = (db: DatabaseSync) =>
    db
      .prepare(
        `SELECT status s, plan_code p, billing_interval i, pending_billing_interval pi, pending_plan_code pp, current_period_end e FROM store_subscriptions`
      )
      .get() as {
      s: string;
      p: string;
      i: string;
      pi: string | null;
      pp: string | null;
      e: number;
    };
  const seedSub = (
    db: DatabaseSync,
    status: 'active' | 'trialing',
    interval: string,
    end: number
  ) =>
    db
      .prepare(
        `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, current_period_start, current_period_end, billing_method) VALUES ('s1', ?, 'growth', ?, ?, ?, ?, 'instapay')`
      )
      .run(STORE, status, interval, Date.now(), end);

  it('active yearly store picks monthly: stays yearly with monthly pending, period untouched, payment quote is monthly', async () => {
    const db = rig();
    const end = Date.now() + YEAR;
    seedSub(db, 'active', 'yearly', end);
    const details = await chooseInstapayPlan({
      storeId: STORE,
      planCode: 'growth',
      interval: 'monthly',
    });
    expect(subRow(db)).toMatchObject({ s: 'active', i: 'yearly', pi: 'monthly', e: end });
    expect(details!.interval).toBe('monthly');
  });

  it('pay: recording the monthly payment makes monthly current and clears the pending pick', async () => {
    const db = rig();
    seedSub(db, 'active', 'yearly', Date.now() + YEAR);
    await chooseInstapayPlan({ storeId: STORE, planCode: 'growth', interval: 'monthly' });
    expect(subRow(db).pi).toBe('monthly');
    const sub = db.prepare('SELECT id, updated_at u FROM store_subscriptions').get() as {
      id: string;
      u: number;
    };
    const end = new Date(Date.now() + YEAR + 30 * 86_400_000);
    const out = await commitManualPaymentD1({
      eventId: EV,
      idempotencyKey: 'manual:pend-1',
      storeId: STORE,
      subscriptionId: sub.id,
      planCode: 'growth',
      interval: 'monthly',
      periodStart: new Date(Date.now() + YEAR),
      periodEnd: end,
      amountMinor: 1000,
      providerRef: 'pend-1',
      vatMinor: 0,
      vat: null,
      raw: {},
      anchorDay: 5,
      billingMethod: 'instapay',
      expectedSubUpdatedAt: new Date(sub.u),
      now: new Date(),
    });
    expect(out).toBe('applied');
    expect(subRow(db)).toMatchObject({ s: 'active', i: 'monthly', pi: null, pp: null });
  });

  it('abandon: picking the current interval again leaves the interval untouched', async () => {
    const db = rig();
    seedSub(db, 'active', 'yearly', Date.now() + YEAR);
    await chooseInstapayPlan({ storeId: STORE, planCode: 'growth', interval: 'monthly' });
    await chooseInstapayPlan({ storeId: STORE, planCode: 'growth', interval: 'yearly' });
    expect(subRow(db)).toMatchObject({ i: 'yearly', pi: null });
  });

  it('a trialing store still writes the interval directly (no active period to protect)', async () => {
    const db = rig();
    seedSub(db, 'trialing', 'monthly', Date.now() + 7 * 86_400_000);
    await chooseInstapayPlan({ storeId: STORE, planCode: 'growth', interval: 'yearly' });
    expect(subRow(db)).toMatchObject({ s: 'trialing', i: 'yearly', pi: null });
  });
});

describe('settle lease', () => {
  it('a re-settle after a crash between "subscription moved" and "status flipped" applies nothing twice and raises no false alarm', async () => {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, current_period_start, current_period_end) VALUES ('s1', ?, 'basic', 'active', ?, ?)`
    ).run(STORE, Date.now() + 1000, Date.now() + 30 * 86_400_000);
    // the previous attempt: lease held (expired), subscription already on the new plan, status still pending
    ledger(db, { failure_reason: 'settling', updated_at: Date.now() - 600_000 });
    const startedBefore = (
      db.prepare('SELECT current_period_start s FROM store_subscriptions').get() as { s: number }
    ).s;
    const effects: never[] = [];
    const out = await settleInTx(
      prisma as never,
      EV,
      { status: 'succeeded', providerRef: 'r', amountSource: 'charge_request' } as never,
      new Date(),
      effects
    );
    expect(out.transitioned).toBe(true);
    expect(
      db.prepare('SELECT status, failure_reason f FROM billing_events WHERE id = ?').get(EV)
    ).toEqual({ status: 'succeeded', f: null });
    expect(
      (db.prepare('SELECT current_period_start s FROM store_subscriptions').get() as { s: number })
        .s
    ).toBe(startedBefore);
    expect(storeUpdateMock).toHaveBeenCalledTimes(1); // the Postgres tier is repeated (idempotent), not skipped
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'payment_recorded' }));
  });

  it('a renewal that carried a plan change and crashed after it still clears the shop (RESOLVE-SWR-2)', async () => {
    const db = rig();
    const oldEnd = Date.now() - 1000;
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, current_period_start, current_period_end) VALUES ('s1', ?, 'basic', 'active', ?, ?)`
    ).run(STORE, oldEnd, oldEnd + 30 * 86_400_000);
    ledger(db, {
      type: 'renewal',
      for_period_end: oldEnd,
      failure_reason: 'settling',
      updated_at: Date.now() - 600_000,
    });
    const effects: Array<{ kind: string }> = [];
    await settleInTx(
      prisma as never,
      EV,
      { status: 'succeeded', providerRef: 'r', amountSource: 'charge_request' } as never,
      new Date(),
      effects as never
    );
    expect(storeUpdateMock).toHaveBeenCalledTimes(1);
    expect(effects.map(x => x.kind)).toEqual(['plan_changed', 'payment_recorded']);
  });

  it('expireStaleCheckouts leaves a row that holds the lease alone', async () => {
    const db = rig();
    ledger(db, { failure_reason: 'settling', created_at: Date.now() - 10 * 86_400_000 });
    ledger(db, {
      id: '44444444-4444-4444-8444-444444444444',
      idempotency_key: 'k2',
      created_at: Date.now() - 10 * 86_400_000,
    });
    expect(await expireStaleCheckouts(new Date())).toBe(1);
    expect(db.prepare(`SELECT id, status FROM billing_events ORDER BY id`).all()).toEqual([
      { id: EV, status: 'pending' },
      { id: '44444444-4444-4444-8444-444444444444', status: 'failed' },
    ]);
  });
});

describe('manual payment: ledger + subscription are ONE atomic batch', () => {
  const pay = (over: Record<string, unknown> = {}) => ({
    eventId: EV,
    idempotencyKey: 'manual:ref-1',
    storeId: STORE,
    subscriptionId: null as string | null,
    planCode: 'growth',
    interval: 'monthly',
    periodStart: new Date(1_000_000),
    periodEnd: new Date(9_000_000),
    amountMinor: 5000,
    providerRef: 'ref-1',
    vatMinor: 0,
    vat: null,
    raw: { m: 1 },
    anchorDay: 5,
    billingMethod: 'instapay',
    expectedSubUpdatedAt: null as Date | null,
    now: new Date(2_000_000),
    ...over,
  });

  it('applies both, is idempotent on the key, and a conflicting subscription writes NOTHING', async () => {
    const db = rig();
    expect(await commitManualPaymentD1(pay())).toBe('applied');
    expect(
      db
        .prepare('SELECT plan_code p, status s, current_period_end e FROM store_subscriptions')
        .get()
    ).toEqual({ p: 'growth', s: 'active', e: 9_000_000 });
    expect(db.prepare('SELECT COUNT(*) n FROM billing_events').get()).toEqual({ n: 1 });
    expect(await commitManualPaymentD1(pay({ now: new Date(3_000_000) }))).toBe('duplicate'); // retry, same key
    expect(db.prepare('SELECT updated_at u FROM store_subscriptions').get()).toEqual({
      u: 2_000_000,
    }); // not touched again

    // the subscription moved after the period was computed (expected updated_at is stale) -> nothing is written
    const out = await commitManualPaymentD1(
      pay({
        idempotencyKey: 'manual:ref-2',
        eventId: '55555555-5555-4555-8555-555555555555',
        subscriptionId: 'x',
        expectedSubUpdatedAt: new Date(1),
        now: new Date(4_000_000),
      })
    );
    expect(out).toBe('conflict');
    expect(db.prepare('SELECT COUNT(*) n FROM billing_events').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT current_period_end e FROM store_subscriptions').get()).toEqual({
      e: 9_000_000,
    });
  });
});

describe('free-month grants: subscription move + every grant claim in one batch', () => {
  const setup = (db: DatabaseSync, n = 2) => {
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, current_period_end) VALUES ('s1', ?, 'growth', 'active', 1000)`
    ).run(STORE);
    for (let i = 0; i < n; i++)
      db.prepare(
        `INSERT INTO billing_grants (id, kind, beneficiary_id, status, idempotency_key) VALUES (?, 'founding', ?, 'pending', ?)`
      ).run(`g${i}`, STORE, `k${i}`);
  };
  const args = (n: number, over: Record<string, unknown> = {}) => ({
    storeId: STORE,
    status: 'active',
    currentPeriodEnd: new Date(1000),
    trialEndsAt: null,
    trialing: false,
    now: new Date(5000),
    grants: Array.from({ length: n }, (_, i) => ({
      id: `g${i}`,
      before: new Date(1000 + i * 100),
      after: new Date(1100 + i * 100),
    })),
    ...over,
  });

  it('applies all N and moves the period once', async () => {
    const db = rig();
    setup(db);
    expect(await applyGrantsBatchD1(args(2) as never)).toBe(2);
    expect(db.prepare(`SELECT status FROM billing_grants ORDER BY id`).all()).toEqual([
      { status: 'applied' },
      { status: 'applied' },
    ]);
    expect(db.prepare('SELECT current_period_end e FROM store_subscriptions').get()).toEqual({
      e: 1200,
    });
  });

  it('a subscription that moved underneath loses NO free month: grants stay pending, nothing half-applied', async () => {
    const db = rig();
    setup(db);
    db.prepare('UPDATE store_subscriptions SET current_period_end = 9999').run(); // a renewal landed first
    expect(await applyGrantsBatchD1(args(2) as never)).toBe(0);
    expect(db.prepare(`SELECT status FROM billing_grants`).all()).toEqual([
      { status: 'pending' },
      { status: 'pending' },
    ]);
    expect(db.prepare('SELECT current_period_end e FROM store_subscriptions').get()).toEqual({
      e: 9999,
    });
  });

  it('a grant another run already took makes the whole batch miss (all or nothing)', async () => {
    const db = rig();
    setup(db);
    db.prepare(
      `UPDATE billing_grants SET status = 'applied', applied_at = 1, period_end_before = 1, period_end_after = 2 WHERE id = 'g1'`
    ).run();
    expect(await applyGrantsBatchD1(args(2) as never)).toBe(0);
    expect(db.prepare(`SELECT status FROM billing_grants WHERE id = 'g0'`).get()).toEqual({
      status: 'pending',
    });
    expect(db.prepare('SELECT current_period_end e FROM store_subscriptions').get()).toEqual({
      e: 1000,
    });
  });
});

describe('the write observer (Ebda Chat plan_changed) still sees D1 writes', () => {
  it('router writes, the manual-payment batch and the grants batch all notify it', async () => {
    const db = rig();
    const seen: Array<{ model: string; operation: string }> = [];
    setModelWriteObserver(e => seen.push({ model: e.model, operation: e.operation }));
    try {
      await prisma.storeSubscription.create({ data: { storeId: STORE, planCode: 'growth' } });
      expect(seen).toContainEqual({ model: 'StoreSubscription', operation: 'create' });
      seen.length = 0;
      await prisma.storeSubscription.findUnique({ where: { storeId: STORE } });
      expect(seen).toHaveLength(0); // reads are not writes
      db.prepare('DELETE FROM store_subscriptions').run();
      await commitManualPaymentD1({
        eventId: EV,
        idempotencyKey: 'm',
        storeId: STORE,
        subscriptionId: null,
        planCode: 'growth',
        interval: 'monthly',
        periodStart: new Date(1),
        periodEnd: new Date(2),
        amountMinor: 1,
        providerRef: 'r',
        vatMinor: 0,
        vat: null,
        raw: {},
        anchorDay: 1,
        billingMethod: 'instapay',
        expectedSubUpdatedAt: null,
        now: new Date(3),
      });
      expect(seen.some(e => e.model === 'StoreSubscription')).toBe(true);
    } finally {
      setModelWriteObserver(undefined);
    }
  });
});

describe('freeze lifecycle', () => {
  const putFreeze = (db: DatabaseSync, expiresAt?: number) =>
    db
      .prepare(`INSERT INTO system_settings (id, key, value) VALUES ('f', ?, ?)`)
      .run(freezeKey('billing'), JSON.stringify(expiresAt === undefined ? {} : { expiresAt }));

  it('an EXPIRED freeze is ignored (writes flow) and pages once', async () => {
    const db = rig();
    db.prepare('DELETE FROM system_settings').run(); // no marker
    putFreeze(db, Date.now() - 1000);
    vi.mocked(sendAlert).mockClear();
    expect(await platformFamilyOnD1ForWrite('billing')).toBe(false); // not frozen, not moved
    expect(await platformFamilyOnD1ForWrite('billing')).toBe(false);
    expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendAlert).mock.calls[0][0]).toMatchObject({ level: 'p1' });
  });

  it('marker AND freeze: writes are refused (no mixed backends in the settle window); reads see D1', async () => {
    const db = rig();
    putFreeze(db, Date.now() + 60_000);
    await expect(platformFamilyOnD1ForWrite('billing')).rejects.toMatchObject({
      statusCode: 503,
      code: 'PLATFORM_FAMILY_FROZEN',
    });
    expect(await platformFamilyOnD1('billing')).toBe(true);
    db.prepare('DELETE FROM system_settings WHERE key = ?').run(freezeKey('billing'));
    expect(await platformFamilyOnD1ForWrite('billing')).toBe(true);
  });

  it('"off" is never cached while a freeze row exists', async () => {
    const db = rig();
    db.prepare('DELETE FROM system_settings').run();
    putFreeze(db, Date.now() + 60_000);
    expect(await platformFamilyOnD1('billing')).toBe(false);
    db.prepare(`INSERT INTO system_settings (id, key, value) VALUES ('c2', ?, '{}')`).run(
      cutoverKey('billing')
    );
    expect(await platformFamilyOnD1('billing')).toBe(true); // the very next read sees the marker, no 10 s wait
  });

  it('the frozen error carries a retry hint and an Arabic message for the admin UI', async () => {
    const db = rig();
    db.prepare('DELETE FROM system_settings').run();
    putFreeze(db, Date.now() + 60_000);
    await expect(platformFamilyOnD1ForWrite('billing')).rejects.toMatchObject({
      details: { retryable: true, messageAr: expect.stringContaining('جرّب تاني') },
    });
  });
});

describe('runtime guard: a routed model reaching Postgres after the flip throws', () => {
  it('the registered guard fires for a cached-on family only', async () => {
    rig();
    const guard = captured.guard!;
    expect(() => guard('Plan', 'findMany')).not.toThrow(); // not yet seen on in this isolate: the router's Postgres leg
    await platformFamilyOnD1('billing'); // marker seen -> cached on
    expect(() => guard('Plan', 'findMany')).toThrow(/ROUTED_MODEL_ON_POSTGRES/);
    expect(() => guard('StoreSubscription', 'update')).toThrow(/ROUTED_MODEL_ON_POSTGRES/);
    expect(() => guard('Product', 'findMany')).not.toThrow(); // a model of no routed family is untouched
  });
});

describe('grants batch is chunked under the bound-parameter cap', () => {
  it('120 pending grants apply in chunks, in order, each chunk atomic', async () => {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status, current_period_end) VALUES ('s1', ?, 'growth', 'active', 1000)`
    ).run(STORE);
    const grants = Array.from({ length: 120 }, (_, i) => {
      db.prepare(
        `INSERT INTO billing_grants (id, kind, beneficiary_id, status, idempotency_key) VALUES (?, 'founding', ?, 'pending', ?)`
      ).run(`g${i}`, STORE, `k${i}`);
      return { id: `g${i}`, before: new Date(1000 + i), after: new Date(1001 + i) };
    });
    const n = await applyGrantsBatchD1({
      storeId: STORE,
      status: 'active',
      currentPeriodEnd: new Date(1000),
      trialEndsAt: null,
      trialing: false,
      now: new Date(5000),
      grants,
    } as never);
    expect(n).toBe(120);
    expect(
      db.prepare(`SELECT COUNT(*) n FROM billing_grants WHERE status = 'applied'`).get()
    ).toEqual({ n: 120 });
    expect(db.prepare('SELECT current_period_end e FROM store_subscriptions').get()).toEqual({
      e: 1120,
    });
  });
});

describe('stuck leases and tier reconciliation', () => {
  it('a STALE lease no longer blocks expiry; a live one still does', async () => {
    const db = rig();
    const old = Date.now() - 10 * 86_400_000;
    ledger(db, { failure_reason: 'settling', created_at: old, updated_at: Date.now() - 600_000 });
    expect(await expireStaleCheckouts(new Date())).toBe(1);
  });

  it('reconcilePlanTiers repairs stores.plan to the subscription tier and pages', async () => {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES ('s1', ?, 'growth', 'active')`
    ).run(STORE);
    db.prepare(`UPDATE stores SET plan = 'free' WHERE id = ?`).run(STORE);
    expect(await planTierDriftD1(10)).toEqual([
      { storeId: STORE, current: 'free', tier: 'professional' },
    ]);
    vi.mocked(sendAlert).mockClear();
    expect(await reconcilePlanTiers()).toEqual({ checked: 1, repaired: 1 });
    expect(storeUpdateMock).toHaveBeenCalledWith(expect.anything(), {
      where: { id: STORE },
      data: { plan: 'professional' },
    });
    expect(bustMock).toHaveBeenCalledWith(STORE); // the storefront must not keep the old plan (RESOLVE-SWR-2)
    expect(vi.mocked(sendAlert).mock.calls[0][0]).toMatchObject({ level: 'p1' });
  });

  it('a CANCELED paid subscription is drift while stores.plan keeps the paid tier (#835: repaired to free)', async () => {
    const db = rig();
    // the prod qa-merchant-test shape: status canceled, plan_code growth, stores.plan professional
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES ('s1', ?, 'growth', 'canceled')`
    ).run(STORE);
    db.prepare(`UPDATE stores SET plan = 'professional' WHERE id = ?`).run(STORE);
    expect(await planTierDriftD1(10)).toEqual([
      { storeId: STORE, current: 'professional', tier: 'free' },
    ]);
    // and an already-free directory row of a canceled subscription is NOT drift
    db.prepare(`UPDATE stores SET plan = 'free' WHERE id = ?`).run(STORE);
    expect(await planTierDriftD1(10)).toEqual([]);
  });
});

// built at runtime: a literal that looks like a credential trips the secret scanner
const CARD_REF = ['card', 'ref', 'plain'].join('-');
const RAW_MARK = ['raw', 'body', 'mark'].join('-');

describe('webhooks during the freeze are deferred, not 503d, and applied exactly once', () => {
  const event = {
    eventId: 'wh-frozen',
    kind: 'charge.succeeded',
    merchantOrderId: EV,
    providerRef: 'ref-9',
    amountMinor: 1000,
    currency: 'EGP',
    failureReason: undefined,
    card: undefined,
    occurredAt: new Date(),
    raw: {},
  };
  const provider = {
    name: 'stub',
    isConfigured: () => true,
    verifyWebhook: vi.fn(() => ({ ...event })),
  };
  const freezeNow = (db: DatabaseSync) =>
    db
      .prepare(`INSERT INTO system_settings (id, key, value) VALUES ('fz', ?, ?)`)
      .run(freezeKey('billing'), JSON.stringify({ expiresAt: Date.now() + 60_000 }));
  const unfreeze = (db: DatabaseSync) =>
    db.prepare('DELETE FROM system_settings WHERE key = ?').run(freezeKey('billing'));

  function frozenWorld() {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES ('s1', ?, 'free', 'active')`
    ).run(STORE);
    ledger(db);
    setBillingProviderForTests(provider as never);
    freezeNow(db);
    return db;
  }

  it('authenticated -> stored deferred -> 200; duplicates collapse; nothing applied while frozen', async () => {
    const db = frozenWorld();
    const first = await handleBillingWebhook('stub', Buffer.from('{}'), {});
    expect(first).toEqual({ duplicate: false, outcome: 'deferred', detail: 'family_frozen' });
    await handleBillingWebhook('stub', Buffer.from('{}'), {}); // the provider delivers it twice
    expect(db.prepare(`SELECT outcome FROM billing_webhook_events`).all()).toEqual([
      { outcome: 'deferred' },
    ]);
    expect(db.prepare('SELECT status FROM billing_events WHERE id = ?').get(EV)).toEqual({
      status: 'pending',
    });
    expect(await processDeferredBillingWebhooks()).toBe(0); // still frozen
    expect(storeUpdateMock).not.toHaveBeenCalled();
  });

  it('a deferred row never holds the card token or the raw body in plaintext, and its detail is erased once applied', async () => {
    const db = frozenWorld();
    provider.verifyWebhook.mockImplementation(
      () =>
        ({
          ...event,
          card: { token: CARD_REF, last4: '4242', brand: 'visa' },
        }) as never
    );
    await handleBillingWebhook('stub', Buffer.from(`{"raw":"${RAW_MARK}","v":"${CARD_REF}"}`), {});
    const stored = db.prepare('SELECT detail FROM billing_webhook_events').get() as {
      detail: string;
    };
    expect(stored.detail).toBeTruthy();
    expect(stored.detail).not.toContain(CARD_REF);
    expect(stored.detail).not.toContain(RAW_MARK);
    expect(stored.detail).not.toContain('4242');
    unfreeze(db);
    expect(await processDeferredBillingWebhooks()).toBe(1);
    expect(db.prepare('SELECT outcome, detail FROM billing_webhook_events').get()).toEqual({
      outcome: 'processed',
      detail: null,
    });
    provider.verifyWebhook.mockImplementation(() => ({ ...event }) as never);
  });

  it('a bad signature is NOT stored (authenticate first)', async () => {
    const db = frozenWorld();
    provider.verifyWebhook.mockImplementationOnce(() => {
      throw new Error('INVALID_SIGNATURE');
    });
    await expect(handleBillingWebhook('stub', Buffer.from('{}'), {})).rejects.toThrow(
      'INVALID_SIGNATURE'
    );
    expect(db.prepare('SELECT COUNT(*) n FROM billing_webhook_events').get()).toEqual({ n: 0 });
  });

  it('after the freeze the queue is processed exactly once; a live redelivery afterwards is a replay', async () => {
    const db = frozenWorld();
    await handleBillingWebhook('stub', Buffer.from('{}'), {});
    unfreeze(db);
    expect(await processDeferredBillingWebhooks()).toBe(1);
    expect(db.prepare('SELECT status FROM billing_events WHERE id = ?').get(EV)).toEqual({
      status: 'succeeded',
    });
    expect(db.prepare('SELECT plan_code p FROM store_subscriptions').get()).toEqual({ p: 'basic' });
    expect(db.prepare('SELECT outcome FROM billing_webhook_events').get()).toEqual({
      outcome: 'processed',
    });
    expect(await processDeferredBillingWebhooks()).toBe(0);
    expect(await handleBillingWebhook('stub', Buffer.from('{}'), {})).toMatchObject({
      duplicate: true,
      detail: 'replay',
    });
    expect(storeUpdateMock).toHaveBeenCalledTimes(1); // ONE effect
  });

  it('a live delivery that beats the processor takes the deferred row over; the processor then finds nothing', async () => {
    const db = frozenWorld();
    await handleBillingWebhook('stub', Buffer.from('{}'), {});
    unfreeze(db);
    expect(await handleBillingWebhook('stub', Buffer.from('{}'), {})).toMatchObject({
      outcome: 'processed',
    });
    expect(await processDeferredBillingWebhooks()).toBe(0);
    expect(storeUpdateMock).toHaveBeenCalledTimes(1);
  });

  it('a failed apply puts the row BACK in the queue (the payment is never forgotten) and the next run applies it', async () => {
    const db = frozenWorld();
    await handleBillingWebhook('stub', Buffer.from('{}'), {});
    unfreeze(db);
    storeUpdateMock.mockRejectedValueOnce(new Error('postgres down'));
    expect(await processDeferredBillingWebhooks()).toBe(0);
    expect(db.prepare('SELECT outcome FROM billing_webhook_events').get()).toEqual({
      outcome: 'deferred',
    });
    expect(await processDeferredBillingWebhooks()).toBe(1);
    expect(db.prepare('SELECT status FROM billing_events WHERE id = ?').get(EV)).toEqual({
      status: 'succeeded',
    });
  });
});

describe('#627: a paid subscription charge we cannot match is HELD, alerted and resolvable, never ignored', () => {
  const paid = (over: Record<string, unknown> = {}) =>
    ({ ...(hook() as unknown as Record<string, unknown>), ...over }) as never;

  it.each([
    ['amount_mismatch', { amountMinor: 900 }],
    ['currency_mismatch', { currency: 'USD' }],
    ['amount_missing', { amountMinor: null }],
    ['currency_missing', { currency: null }],
  ])(
    '%s: held with the facts, the ledger row stays pending, a P1 alert goes out',
    async (reason, over) => {
      const db = rig();
      ledger(db);
      vi.mocked(sendAlert).mockClear();
      const r = await applyWebhookEvent('stub', paid({ eventId: `wh-${reason}`, ...over }));
      expect(r).toMatchObject({ duplicate: false, outcome: 'held', detail: reason });
      expect(db.prepare('SELECT status FROM billing_events WHERE id = ?').get(EV)).toEqual({
        status: 'pending',
      });
      const row = db.prepare('SELECT outcome, detail FROM billing_webhook_events').get() as {
        outcome: string;
        detail: string;
      };
      expect(row.outcome).toBe('held');
      expect(JSON.parse(row.detail)).toMatchObject({
        reason,
        kind: 'charge.succeeded',
        merchantOrderId: EV,
        expectedMinor: 1000,
        expectedCurrency: 'EGP',
      });
      expect(sendAlert).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'p1', source: `billing.webhook.held.${reason}` })
      );
      // a redelivery is a replay: the fact stays held, nothing applies
      expect(
        await applyWebhookEvent('stub', paid({ eventId: `wh-${reason}`, ...over }))
      ).toMatchObject({
        duplicate: true,
      });
    }
  );

  it('an unknown order is held too (the merchant paid; we have no row to settle)', async () => {
    rig();
    const r = await applyWebhookEvent(
      'stub',
      paid({ eventId: 'wh-unknown', merchantOrderId: '44444444-4444-4444-8444-444444444444' })
    );
    expect(r).toMatchObject({ outcome: 'held', detail: 'unknown_order' });
  });

  it('a FAILED charge that mismatches is still only ignored (no money moved)', async () => {
    const db = rig();
    ledger(db);
    const r = await applyWebhookEvent(
      'stub',
      paid({ eventId: 'wh-fail', kind: 'charge.failed', amountMinor: 900 })
    );
    expect(r).toMatchObject({ outcome: 'ignored', detail: 'amount_mismatch' });
  });

  it('the super-admin queue lists it; resolving moves it out once, with who and why', async () => {
    const db = rig();
    ledger(db);
    await applyWebhookEvent('stub', paid({ eventId: 'wh-q', amountMinor: 900 }));
    const open = await listHeldBillingWebhooks({ status: 'open' });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ reason: 'amount_mismatch', gotMinor: 900, status: 'open' });
    await resolveHeldBillingWebhook({
      id: open[0].id,
      actorId: 'admin-1',
      action: 'refunded',
      note: 'refunded at Kashier',
      audit: async () => undefined,
    });
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(0);
    const done = await listHeldBillingWebhooks({ status: 'resolved' });
    expect(done[0]).toMatchObject({
      resolution: { action: 'refunded', by: 'admin-1', note: 'refunded at Kashier' },
    });
    await expect(
      resolveHeldBillingWebhook({
        id: open[0].id,
        actorId: 'a',
        action: 'credited',
        note: 'again',
        audit: async () => undefined,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'HELD_PAYMENT_NOT_OPEN' });
  });
});

describe('#627 review: ONE may-settle predicate on every settle path (a held charge never upgrades the plan later)', () => {
  const OLD = new Date('2026-01-01T00:00:00Z');
  const NOW = new Date('2026-01-02T00:00:00Z');
  const renewal = (db: DatabaseSync, over: Record<string, unknown> = {}) => {
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES ('s1', ?, 'free', 'active')`
    ).run(STORE);
    ledger(db, { type: 'renewal', provider_ref: 'ref-1', created_at: OLD.getTime(), ...over });
  };
  const gateway = (answer: Record<string, unknown> | null) =>
    ({
      name: 'stub',
      getChargeStatus: async () => answer,
    }) as never;
  const plan = (db: DatabaseSync) =>
    (db.prepare('SELECT plan_code p FROM store_subscriptions').get() as { p: string }).p;
  const status = (db: DatabaseSync) =>
    db.prepare('SELECT status s, failure_reason f FROM billing_events WHERE id = ?').get(EV) as {
      s: string;
      f: string | null;
    };

  it('the reviewer repro: billed 1000, signed 900 -> held; the stuck-charge sweep then gets SUCCESS and does NOT upgrade', async () => {
    const db = rig();
    renewal(db);
    const held = await applyWebhookEvent('stub', paid900());
    expect(held).toMatchObject({ outcome: 'held', detail: 'amount_mismatch' });
    expect(status(db)).toEqual({ s: 'pending', f: 'held:amount_mismatch' });
    const out = await sweepStuckCharges(
      NOW,
      gateway({
        status: 'succeeded',
        chargeId: 'ref-1',
        raw: {},
        amountMinor: 1000,
        currency: 'EGP',
      })
    );
    expect(out.settled).toBe(0);
    expect(plan(db)).toBe('free');
    expect(status(db).s).toBe('pending');
  });

  it('the sweep never settles a SUCCESS that states no amount: the row is held and queued for a person', async () => {
    const db = rig();
    renewal(db);
    vi.mocked(sendAlert).mockClear();
    const out = await sweepStuckCharges(
      NOW,
      gateway({ status: 'succeeded', chargeId: 'ref-1', raw: {} })
    );
    expect(out.settled).toBe(0);
    expect(plan(db)).toBe('free');
    expect(status(db)).toEqual({ s: 'pending', f: 'held:amount_missing' });
    const q = await listHeldBillingWebhooks({ status: 'open' });
    expect(q).toEqual([expect.objectContaining({ reason: 'amount_missing', merchantOrderId: EV })]);
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'billing.webhook.held.amount_missing' })
    );
    // the next sweep tick does not queue it twice
    await sweepStuckCharges(NOW, gateway({ status: 'succeeded', chargeId: 'ref-1', raw: {} }));
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
  });

  it('the sweep still settles a SUCCESS whose stated amount and currency match the row', async () => {
    const db = rig();
    renewal(db);
    const out = await sweepStuckCharges(
      NOW,
      gateway({
        status: 'succeeded',
        chargeId: 'ref-1',
        raw: {},
        amountMinor: 1000,
        currency: 'EGP',
      })
    );
    expect(out.settled).toBe(1);
    expect(status(db).s).toBe('succeeded');
  });

  it('a FAILED settle (an unreadable card, a declined gateway lookup) never closes a held row either', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const r = await settleInTx(
      prisma as never,
      EV,
      { status: 'failed', failureReason: 'payment_method_unreadable' },
      NOW,
      []
    );
    expect(r).toMatchObject({ transitioned: false, refused: 'held' });
    expect(status(db)).toEqual({ s: 'pending', f: 'held:amount_mismatch' });
  });

  it('a later signed delivery on a held row is held too, never processed', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const again = await applyWebhookEvent(
      'stub',
      paid900({ eventId: 'wh-other', amountMinor: 1000 })
    );
    expect(again).toMatchObject({ outcome: 'held', detail: 'row_already_held' });
    expect(plan(db)).toBe('free');
  });

  it('maySettle: the rules, one by one', () => {
    const row = { type: 'renewal', amountMinor: 1000, currency: 'EGP', failureReason: null };
    expect(maySettle(row, { status: 'succeeded', amountSource: 'charge_request' })).toEqual({
      ok: true,
    });
    expect(maySettle(row, { status: 'succeeded' })).toEqual({
      ok: false,
      reason: 'amount_missing',
    });
    expect(
      maySettle(row, { status: 'succeeded', amountSource: 'gateway', amountMinor: 1000 })
    ).toEqual({ ok: false, reason: 'currency_missing' });
    expect(
      maySettle(row, {
        status: 'succeeded',
        amountSource: 'gateway',
        amountMinor: 1000,
        currency: 'egp',
      })
    ).toEqual({ ok: true });
    expect(maySettle({ ...row, failureReason: 'held:x' }, { status: 'failed' })).toEqual({
      ok: false,
      reason: 'held',
    });
    expect(
      maySettle({ ...row, failureReason: 'held_resolved:refunded' }, { status: 'succeeded' })
    ).toEqual({ ok: false, reason: 'resolved' });
    expect(maySettle({ ...row, type: 'card_setup' }, { status: 'succeeded' })).toEqual({
      ok: true,
    });
  });

  it.each(['refunded', 'credited'] as const)(
    'held_resolved is FINAL: hold (SUCCESS, no amount) -> resolve %s -> a late signed webhook is recorded + alerted, never settles',
    async action => {
      const db = rig();
      renewal(db);
      await sweepStuckCharges(NOW, gateway({ status: 'succeeded', chargeId: 'ref-1', raw: {} }));
      const [h] = await listHeldBillingWebhooks({ status: 'open' });
      await resolveHeldBillingWebhook({
        id: h.id,
        actorId: 'a',
        action,
        note: 'decided',
        audit: async () => undefined,
      });
      expect(status(db)).toEqual({ s: 'failed', f: `held_resolved:${action}` });
      vi.mocked(sendAlert).mockClear();
      const late = await applyWebhookEvent(
        'stub',
        paid900({ eventId: 'wh-late', amountMinor: 1000 })
      );
      expect(late).toMatchObject({ outcome: 'held', detail: 'row_resolved' });
      expect(status(db)).toEqual({ s: 'failed', f: `held_resolved:${action}` });
      expect(plan(db)).toBe('free');
      expect(sendAlert).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'p1', source: 'billing.webhook.held.row_resolved' })
      );
      const q = await listHeldBillingWebhooks({ status: 'open' });
      expect(q).toEqual([expect.objectContaining({ reason: 'row_resolved', eventId: 'wh-late' })]);
      // a late AMOUNT-MISMATCHED delivery must not re-open the hold either
      await applyWebhookEvent('stub', paid900({ eventId: 'wh-late2' }));
      expect(status(db)).toEqual({ s: 'failed', f: `held_resolved:${action}` });
      // and the shared predicate / a direct settle refuses too
      const r = await settleInTx(
        prisma as never,
        EV,
        { status: 'succeeded', amountSource: 'charge_request' },
        NOW,
        []
      );
      expect(r).toMatchObject({ transitioned: false, refused: 'resolved' });
      expect(plan(db)).toBe('free');
    }
  );

  it('resolve is retriable: a failing LEDGER close leaves the queue entry open; a failing QUEUE close is completed by the retry', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const [h] = await listHeldBillingWebhooks({ status: 'open' });
    const go = () =>
      resolveHeldBillingWebhook({
        id: h.id,
        actorId: 'a',
        action: 'credited',
        note: 'credited by hand',
        audit: async () => undefined,
      });
    // step 1 (ledger) throws: nothing is closed, the entry is still OPEN and un-resolved
    db.exec(
      `CREATE TRIGGER boom1 BEFORE UPDATE ON billing_events WHEN NEW.failure_reason LIKE 'held_resolved:%' BEGIN SELECT RAISE(ABORT, 'boom1'); END`
    );
    await expect(go()).rejects.toThrow();
    db.exec('DROP TRIGGER boom1');
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
    expect(status(db)).toEqual({ s: 'pending', f: 'held:amount_mismatch' });
    // step 2 (queue) throws AFTER the ledger closed: the ledger is final, the entry is still open
    db.exec(
      `CREATE TRIGGER boom2 BEFORE UPDATE ON billing_webhook_events WHEN NEW.outcome = 'held_resolved' BEGIN SELECT RAISE(ABORT, 'boom2'); END`
    );
    await expect(go()).rejects.toThrow();
    db.exec('DROP TRIGGER boom2');
    expect(status(db)).toEqual({ s: 'failed', f: 'held_resolved:credited' });
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
    // retry completes (idempotent), and a second one is the usual 409
    await go();
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(0);
    expect(await listHeldBillingWebhooks({ status: 'resolved' })).toHaveLength(1);
    expect(plan(db)).toBe('free');
    await expect(go()).rejects.toMatchObject({ statusCode: 409, code: 'HELD_PAYMENT_NOT_OPEN' });
  });

  it('a second delivery with a DIFFERENT reason keeps the FIRST hold reason on the row and is recorded in the queue', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const second = await applyWebhookEvent(
      'stub',
      paid900({ eventId: 'wh-b', amountMinor: 1000, currency: 'USD' })
    );
    expect(second).toMatchObject({ outcome: 'held' });
    expect(status(db)).toEqual({ s: 'pending', f: 'held:amount_mismatch' });
    const q = await listHeldBillingWebhooks({ status: 'open' });
    expect(q.map(x => x.eventId).sort()).toEqual(['wh-900', 'wh-b']);
    expect(q.find(x => x.eventId === 'wh-b')).toMatchObject({ reason: 'currency_mismatch' });
    expect(q.find(x => x.eventId === 'wh-900')).toMatchObject({ reason: 'amount_mismatch' });
  });

  it('a hold on an already SUCCEEDED row queues nothing', async () => {
    const db = rig();
    renewal(db);
    db.prepare(`UPDATE billing_events SET status = 'succeeded' WHERE id = ?`).run(EV);
    vi.mocked(sendAlert).mockClear();
    const r = await settleInTx(
      prisma as never,
      EV,
      { status: 'succeeded', amountSource: 'gateway' },
      NOW,
      []
    );
    expect(r).toEqual({ transitioned: false });
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(0);
  });

  it('the held-at-settle alert names the PROVIDER, not the webhook kind', async () => {
    const db = rig();
    renewal(db);
    vi.mocked(sendAlert).mockClear();
    await sweepStuckCharges(NOW, gateway({ status: 'succeeded', chargeId: 'ref-1', raw: {} }));
    expect(sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ provider: 'stub', eventId: `settle:${EV}` }),
      })
    );
  });

  it('resolve: the audit row is written FIRST (a failing audit changes nothing), then the held row is closed', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const [h] = await listHeldBillingWebhooks({ status: 'open' });
    await expect(
      resolveHeldBillingWebhook({
        id: h.id,
        actorId: 'a',
        action: 'refunded',
        note: 'refunded at Kashier',
        audit: async () => {
          throw new Error('audit down');
        },
      })
    ).rejects.toThrow('audit down');
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
    const order: string[] = [];
    await resolveHeldBillingWebhook({
      id: h.id,
      actorId: 'a',
      action: 'refunded',
      note: 'refunded at Kashier',
      audit: async () => {
        order.push('audit');
        expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
      },
    });
    expect(order).toEqual(['audit']);
    expect(status(db)).toEqual({ s: 'failed', f: 'held_resolved:refunded' });
    // and the sweep leaves a resolved row alone
    await sweepStuckCharges(
      NOW,
      gateway({
        status: 'succeeded',
        chargeId: 'ref-1',
        raw: {},
        amountMinor: 1000,
        currency: 'EGP',
      })
    );
    expect(plan(db)).toBe('free');
  });

  // Review of #687 (info): the `charge_request` trust path (the gateway's direct answer to OUR charge of this row's amount).
  describe('charge_request trust path', () => {
    const settleAs = (o: Record<string, unknown>) =>
      settleInTx(
        prisma as never,
        EV,
        {
          status: 'succeeded',
          providerRef: 'ref-1',
          amountSource: 'charge_request',
          ...o,
        } as never,
        NOW,
        []
      );

    it('our own charge call that states nothing more settles the row and applies the plan, once', async () => {
      const db = rig();
      renewal(db, { type: 'upgrade' }); // an upgrade row: settling it moves the plan free -> basic
      const r = await settleAs({});
      expect(r).toMatchObject({ transitioned: true });
      expect(status(db)).toMatchObject({ s: 'succeeded' });
      expect(plan(db)).toBe('basic');
      // a replay of the same answer changes nothing
      expect(await settleAs({})).toMatchObject({ transitioned: false });
      expect(plan(db)).toBe('basic');
    });

    it('a stated amount or currency that disagrees is HELD (queued, P1), never settled on the strength of the call', async () => {
      for (const [stated, reason] of [
        [{ amountMinor: 900, currency: 'EGP' }, 'amount_mismatch'],
        [{ amountMinor: 1000, currency: 'USD' }, 'currency_mismatch'],
      ] as const) {
        const db = rig();
        renewal(db);
        vi.mocked(sendAlert).mockClear();
        const r = await settleAs(stated);
        expect(r).toMatchObject({ transitioned: false, held: expect.objectContaining({ reason }) });
        expect(status(db)).toEqual({ s: 'pending', f: `held:${reason}` });
        expect(plan(db)).toBe('free');
        expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
      }
    });

    it('a stated amount and currency that MATCH settle, and the trust path never bypasses an open hold', async () => {
      const db = rig();
      renewal(db);
      expect(await settleAs({ amountMinor: 1000, currency: 'egp' })).toMatchObject({
        transitioned: true,
      });
      const held = rig();
      renewal(held);
      await applyWebhookEvent('stub', paid900());
      expect(await settleAs({})).toMatchObject({ transitioned: false, refused: 'held' });
      expect(plan(held)).toBe('free');
    });

    it('maySettle: the rule table for charge_request', () => {
      const row = { type: 'renewal', amountMinor: 1000, currency: 'EGP', failureReason: null };
      const may = (o: Record<string, unknown>) =>
        maySettle(row, { status: 'succeeded', amountSource: 'charge_request', ...o } as never);
      expect(may({})).toEqual({ ok: true });
      expect(may({ amountMinor: 1000, currency: 'EGP' })).toEqual({ ok: true });
      expect(may({ amountMinor: 999 })).toEqual({ ok: false, reason: 'amount_mismatch' });
      expect(may({ currency: 'USD' })).toEqual({ ok: false, reason: 'currency_mismatch' });
      // a failure is never judged by amount, and a held row is never settled whatever the source
      expect(maySettle(row, { status: 'failed', amountSource: 'charge_request' } as never)).toEqual(
        { ok: true }
      );
      expect(
        maySettle({ ...row, failureReason: 'held:amount_mismatch' }, {
          status: 'succeeded',
          amountSource: 'charge_request',
        } as never)
      ).toEqual({ ok: false, reason: 'held' });
    });
  });

  // Review of #687 (critical): the resolve must never strand a paid merchant. Ledger row first, queue row second, retriable.
  const heldLedger = (db: DatabaseSync) =>
    db.prepare('SELECT status s, failure_reason f FROM billing_events WHERE id = ?').get(EV) as {
      s: string;
      f: string | null;
    };
  const resolveAs = (id: string, action: 'credited' | 'refunded' | 'not_ours') =>
    resolveHeldBillingWebhook({
      id,
      actorId: 'a',
      action,
      note: 'checked at Kashier',
      audit: async () => {},
    });

  it('a throw BETWEEN the two steps (ledger closed, queue close fails): the hold stays open, the retry completes, nothing is applied twice', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const [h] = await listHeldBillingWebhooks({ status: 'open' });
    // inject the failure exactly at the queue close
    db.exec(
      `CREATE TRIGGER fail_queue_close BEFORE UPDATE ON billing_webhook_events WHEN NEW.outcome = 'held_resolved'
       BEGIN SELECT RAISE(ABORT, 'injected: queue close failed'); END`
    );
    await expect(resolveAs(h.id, 'credited')).rejects.toThrow();
    // the ledger row is already closed (settled for the person), the queue entry is still OPEN and listed: no stranded row
    expect(heldLedger(db)).toEqual({ s: 'failed', f: 'held_resolved:credited' });
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(1);
    db.exec('DROP TRIGGER fail_queue_close');
    await resolveAs(h.id, 'credited'); // the retry
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(0);
    expect(await listHeldBillingWebhooks({ status: 'resolved' })).toHaveLength(1);
    expect(heldLedger(db)).toEqual({ s: 'failed', f: 'held_resolved:credited' });
    // exactly once: resolving applies no plan change (a hand credit is a person's act), and a sweep afterwards still cannot upgrade it
    expect(plan(db)).toBe('free');
    expect(db.prepare('SELECT COUNT(*) n FROM billing_events').get()).toEqual({ n: 1 });
    await sweepStuckCharges(
      NOW,
      gateway({
        status: 'succeeded',
        chargeId: 'ref-1',
        raw: {},
        amountMinor: 1000,
        currency: 'EGP',
      })
    );
    expect(plan(db)).toBe('free');
    // and a third click is the usual 409
    await expect(resolveAs(h.id, 'credited')).rejects.toMatchObject({
      code: 'HELD_PAYMENT_NOT_OPEN',
    });
  });

  it('a queue row an EARLIER build already closed while its ledger row stayed held is resolvable again (not a 409), once, with the same action', async () => {
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const [h] = await listHeldBillingWebhooks({ status: 'open' });
    // the old order: queue closed first, ledger close never happened
    db.prepare(
      `UPDATE billing_webhook_events SET outcome = 'held_resolved', detail = json_set(detail, '$.resolution', json('{"action":"credited","note":"x","by":"a"}')) WHERE id = ?`
    ).run(h.id);
    expect(heldLedger(db).f).toBe('held:amount_mismatch'); // stranded shape
    expect(await listHeldBillingWebhooks({ status: 'open' })).toHaveLength(0);
    // a DIFFERENT action than the recorded decision is refused and changes nothing
    await expect(resolveAs(h.id, 'refunded')).rejects.toMatchObject({
      code: 'HELD_PAYMENT_ACTION_CONFLICT',
    });
    expect(heldLedger(db).f).toBe('held:amount_mismatch');
    await resolveAs(h.id, 'credited');
    expect(heldLedger(db)).toEqual({ s: 'failed', f: 'held_resolved:credited' });
    expect(plan(db)).toBe('free');
    await expect(resolveAs(h.id, 'credited')).rejects.toMatchObject({
      code: 'HELD_PAYMENT_NOT_OPEN',
    });
  });

  it('the held queue goes through ONE platform-aware client, not a bare prisma cast at each call site (review of #687)', async () => {
    const src = (await import('node:fs')).readFileSync(
      new URL(
        '../../apps/api/src/services/billing/subscription-billing.service.ts',
        import.meta.url
      ),
      'utf8'
    );
    expect(src).not.toMatch(/prisma as unknown as Tx\)\.billingWebhookEvent/);
    expect(src).toMatch(/async function heldQueueDb\(\)/);
    // and it still works end to end on the D1 rig
    const db = rig();
    renewal(db);
    await applyWebhookEvent('stub', paid900());
    const [h] = await listHeldBillingWebhooks({ status: 'open' });
    await resolveAs(h.id, 'not_ours');
    expect(await listHeldBillingWebhooks({ status: 'resolved' })).toHaveLength(1);
  });
});

function paid900(over: Record<string, unknown> = {}) {
  return {
    kind: 'charge.succeeded',
    eventId: 'wh-900',
    merchantOrderId: EV,
    providerRef: 'ref-1',
    amountMinor: 900,
    currency: 'EGP',
    occurredAt: new Date(),
    failureReason: undefined,
    raw: {},
    customerRef: undefined,
    card: undefined,
    ...over,
  } as never;
}

describe('MONEY-BILL-HELD-2: a hold marker is never overwritten and never marks a row that is not this provider charge', () => {
  const paid = (over: Record<string, unknown> = {}) =>
    ({ ...(hook() as unknown as Record<string, unknown>), ...over }) as never;
  const marker = (db: DatabaseSync, id = EV) =>
    db.prepare('SELECT status s, failure_reason f FROM billing_events WHERE id = ?').get(id) as {
      s: string;
      f: string | null;
    };

  it('unknown_order: a row of ANOTHER provider is queued but its ledger row is not marked held', async () => {
    const db = rig();
    ledger(db, { provider: 'other' });
    const r = await applyWebhookEvent('stub', paid({ eventId: 'wh-foreign' }));
    expect(r).toMatchObject({ outcome: 'held', detail: 'unknown_order' });
    expect(marker(db)).toEqual({ s: 'pending', f: null });
  });

  it('unknown_order: a REFUND row addressed by a charge webhook is queued but not marked held', async () => {
    const db = rig();
    ledger(db, { type: 'refund' });
    const r = await applyWebhookEvent('stub', paid({ eventId: 'wh-refund-row' }));
    expect(r).toMatchObject({ outcome: 'held', detail: 'unknown_order' });
    expect(marker(db)).toEqual({ s: 'pending', f: null });
  });

  it.each(['held:amount_mismatch', 'held_resolved:refunded'])(
    'expireStaleCheckouts leaves a row marked %s alone',
    async failure_reason => {
      const db = rig();
      ledger(db, { failure_reason, created_at: Date.now() - 10 * 86_400_000 });
      expect(await expireStaleCheckouts(new Date())).toBe(0);
      expect(marker(db)).toEqual({ s: 'pending', f: failure_reason });
    }
  );

  it('race: a hold written AFTER maySettle read the row but BEFORE the lease means no settle', async () => {
    const db = rig();
    db.prepare(
      `INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES ('s1', ?, 'free', 'active')`
    ).run(STORE);
    ledger(db);
    let injected = false;
    const be = prisma.billingEvent as unknown as Record<string, unknown>;
    const tx = {
      ...prisma,
      billingEvent: new Proxy(be, {
        get(target, prop) {
          const v = target[prop as string];
          if (prop !== 'updateMany' || typeof v !== 'function') return v;
          return (args: unknown) => {
            if (!injected) {
              injected = true;
              db.prepare(`UPDATE billing_events SET failure_reason = 'held:amount_mismatch'`).run();
            }
            return (v as (a: unknown) => unknown).call(target, args);
          };
        },
      }),
    };
    const effects: never[] = [];
    const out = await settleInTx(
      tx as never,
      EV,
      { status: 'succeeded', providerRef: 'r', amountSource: 'charge_request' } as never,
      new Date(),
      effects
    );
    expect(injected).toBe(true);
    expect(out.transitioned).toBe(false);
    expect(marker(db)).toEqual({ s: 'pending', f: 'held:amount_mismatch' });
    expect(
      (db.prepare('SELECT plan_code p FROM store_subscriptions').get() as { p: string }).p
    ).toBe('free');
    expect(effects).toEqual([]);
  });
});
