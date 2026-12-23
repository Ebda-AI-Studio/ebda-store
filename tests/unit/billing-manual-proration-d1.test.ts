/**
 * PLAN-AI-1 / register row 2461 (Ruling G35-PRORATE-1, manual + InstaPay path), end to end on the D1 ledger: a higher plan paid by
 * transfer inside a paid, running period is the prorated difference, the period is kept, the plan switches once.
 */
import { PLATFORM_MIGRATION_SQL } from '../helpers/platform-migrations';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/api/src/services/alerts.service', () => ({
  sendAlert: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: vi.fn(async () => undefined),
}));
// Ebda VAT off (same stand-in as platform-manual-payment-d1.test.ts)
vi.mock('../../apps/api/src/services/platform-vat.service', async importOriginal => {
  const shared = await import('@ebda/shared');
  return {
    ...(await importOriginal<object>()),
    getPlatformVat: async () => ({ ...shared.DEFAULT_PLATFORM_VAT }),
  };
});
const h = vi.hoisted(() => ({
  storeUpdate: vi.fn(async () => ({})),
  claimUpdateMany: vi.fn(async () => ({ count: 1 })),
  claimFindMany: vi.fn(async () => [{ id: 'claim-1' }]),
  claimFindFirst: vi.fn(
    async (): Promise<{ amountMinor?: number; planCode?: string } | null> => null
  ),
  approve: vi.fn(async () => ['rcpt-1']),
  bust: vi.fn(async (_id: string): Promise<void> => undefined),
}));
vi.mock('../../apps/api/src/services/store.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  bustStoreCachesById: h.bust,
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: h.storeUpdate,
}));
vi.mock(
  '../../apps/api/src/services/payment-providers/instapay-receipt.service',
  async importOriginal => {
    const real = await importOriginal<{ InstapayReceiptService: object }>();
    return {
      ...real,
      InstapayReceiptService: Object.assign(Object.create(real.InstapayReceiptService), {
        approveSubmitted: h.approve,
        deleteImages: vi.fn(async () => undefined),
      }),
    };
  }
);
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  // routed models -> the real routed proxy (D1); the few Postgres models the flow touches -> fakes
  const fake: Record<string, unknown> = {
    store: { findUnique: async () => ({ ownerId: null, billingSuspendedReason: null }) },
    manualPaymentClaim: {
      updateMany: h.claimUpdateMany,
      findMany: h.claimFindMany,
      findFirst: h.claimFindFirst,
    },
  };
  const prisma = new Proxy(real.prisma, {
    get: (t, p) => (typeof p === 'string' && p in fake ? fake[p] : Reflect.get(t, p)),
  });
  return { ...real, prisma, withStore: (_id: string, fn: (tx: unknown) => unknown) => fn(prisma) };
});

import { clearCfBindings, setCfBindings } from '../../apps/api/src/cf/bindings';
import { cutoverKey, resetCutoverCache } from '../../apps/api/src/services/platform/cutover';
import { registerPlatformRouter } from '../../apps/api/src/services/platform/router';
import {
  claimTerms,
  recordManualPayment,
} from '../../apps/api/src/services/billing/account.service';

const MIG = PLATFORM_MIGRATION_SQL;
const A = '11111111-1111-4111-8111-111111111111';

function world() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(MIG);
  const stmt = (sql: string, v: unknown[]) =>
    /^\s*(select|with)/i.test(sql) || /returning/i.test(sql)
      ? { results: db.prepare(sql).all(...(v as never[])) as never[], meta: { changes: 0 } }
      : { results: [], meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) } };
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
    batch: async (l: Array<{ __run: () => { meta: { changes: number } } }>) => {
      db.exec('BEGIN');
      try {
        const out = l.map(s => s.__run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  db.prepare(`INSERT INTO stores (id, name, slug, owner_id) VALUES (?, 'a', 'a', 'o')`).run(A);
  for (const [id, code, tier, price] of [
    ['p0', 'basic', 'starter', 2000],
    ['p', 'growth', 'professional', 5000],
    ['p2', 'pro', 'enterprise', 9000],
  ] as const)
    db.prepare(
      `INSERT INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor) VALUES (?, ?, ?, ?, ?, '{}', ?)`
    ).run(id, code, code, code, tier, price);
  db.prepare(`INSERT INTO system_settings (id, key, value) VALUES ('c', ?, '{}')`).run(
    cutoverKey('billing')
  );
  setCfBindings({ PLATFORM_DB: d1 } as never);
  return db;
}

const START = Date.UTC(2026, 10, 1);
const END = Date.UTC(2026, 11, 1);
// Noon, not midnight: a started day counts, so a claim sent a minute before midnight is quoted one day more than its approval.
const NOW = new Date('2026-11-16T12:00:00Z');

/** Store A on 'basic', monthly, paid 2000 for 2026-11-01..2026-12-01. */
function paidBasic(db: DatabaseSync, paidAt = START) {
  db.prepare(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, billing_interval, current_period_start, current_period_end, billing_anchor_day, updated_at) VALUES ('s', ?, 'basic', 'active', 'monthly', ?, ?, 1, 1)`
  ).run(A, START, END);
  db.prepare(
    `INSERT INTO billing_events (id, store_id, subscription_id, type, plan_code, billing_interval, for_period_end, amount_minor, provider, idempotency_key, status, created_at, updated_at) VALUES ('e0', ?, 's', 'manual_payment', 'basic', 'monthly', ?, 2000, 'manual', 'manual:instapay:base-1', 'succeeded', ?, ?)`
  ).run(A, END, paidAt, paidAt);
}

const input = (over: Record<string, unknown> = {}) => ({
  storeId: A,
  planCode: 'growth',
  interval: 'monthly' as const,
  amountMinor: 1500,
  method: 'instapay' as const,
  reference: '12345678901',
  paidAt: NOW,
  actorId: 'admin',
  now: NOW,
  ...over,
});

beforeEach(() => {
  resetCutoverCache();
  clearCfBindings();
  registerPlatformRouter();
  Object.values(h).forEach(f => f.mockClear());
  h.storeUpdate.mockResolvedValue({});
});

describe('manual upgrade inside a paid period (G35-PRORATE-1)', () => {
  it('records the prorated difference, keeps the period, switches the plan, and flags the ledger row', async () => {
    const db = world();
    paidBasic(db);
    await recordManualPayment(input());
    const sub = db
      .prepare(
        'SELECT plan_code p, current_period_start s, current_period_end e, billing_anchor_day a FROM store_subscriptions WHERE store_id = ?'
      )
      .get(A);
    expect(sub).toEqual({ p: 'growth', s: START, e: END, a: 1 });
    const row = db
      .prepare(
        "SELECT amount_minor a, raw FROM billing_events WHERE idempotency_key LIKE 'manual:instapay:1234%'"
      )
      .get() as { a: number; raw: string };
    expect(row.a).toBe(1500);
    expect(JSON.parse(row.raw)).toMatchObject({ prorated: true });
    expect(h.storeUpdate).toHaveBeenCalledTimes(1);
  });

  it('the full price is refused for it, with the prorated amount as the expected one', async () => {
    const db = world();
    paidBasic(db);
    await expect(recordManualPayment(input({ amountMinor: 5000 }))).rejects.toMatchObject({
      statusCode: 409,
      code: 'AMOUNT_MISMATCH',
      details: { expectedAmountMinor: 1500, amountMinor: 5000 },
    });
    expect(
      db.prepare('SELECT plan_code p FROM store_subscriptions WHERE store_id = ?').get(A)
    ).toEqual({
      p: 'basic',
    });
  });

  it('a second upgrade in the same period credits the first one whole (no double charge)', async () => {
    const db = world();
    paidBasic(db);
    await recordManualPayment(input()); // basic -> growth: 1500
    // growth (5000, bought whole by 2000 + 1500) -> pro (9000), 15 of 30 days left: (9000 - 5000) x 15/30 = 2000
    await recordManualPayment(
      input({ planCode: 'pro', amountMinor: 2000, reference: '99999999999' })
    );
    expect(
      db
        .prepare(
          'SELECT plan_code p, current_period_end e FROM store_subscriptions WHERE store_id = ?'
        )
        .get(A)
    ).toEqual({ p: 'pro', e: END });
  });

  const periodOf = (db: DatabaseSync) =>
    db
      .prepare(
        'SELECT plan_code p, current_period_start s, current_period_end e FROM store_subscriptions WHERE store_id = ?'
      )
      .get(A);

  it('a difference quoted in a period that is over buys no new month: the full price is expected', async () => {
    const db = world();
    paidBasic(db);
    // quoted on 28 Nov for 3 of 30 days: (5000 - 2000) x 3/30 = 300
    h.claimFindFirst.mockResolvedValueOnce({
      amountMinor: 300,
      createdAt: new Date('2026-11-28T00:00:00Z'),
    } as never);
    await expect(
      recordManualPayment(input({ amountMinor: 300, now: new Date('2026-12-02T00:00:00Z') }))
    ).rejects.toMatchObject({ code: 'AMOUNT_MISMATCH', details: { expectedAmountMinor: 5000 } });
    expect(periodOf(db)).toEqual({ p: 'basic', s: START, e: END });
  });

  // two receipts for the same difference: the first buys the upgrade, the second must not buy a month for it
  const sentBefore = () =>
    ({ amountMinor: 1500, createdAt: new Date(NOW.getTime() - 60_000) }) as never;

  it('a claim is worth the difference of the day it was SENT: approved after midnight, it still needs that amount', async () => {
    // sent 15 Nov 23:59 = 16 started days: 3000 x 16/30 = 1600; approved 16 Nov 00:01, when a new claim would be 1500
    const sent = new Date('2026-11-15T23:59:00Z');
    const now = new Date('2026-11-16T00:01:00Z');
    const db = world();
    paidBasic(db);
    h.claimFindFirst.mockResolvedValueOnce({ amountMinor: 1500, createdAt: sent } as never);
    await expect(recordManualPayment(input({ now }))).rejects.toMatchObject({
      code: 'AMOUNT_MISMATCH',
      details: { expectedAmountMinor: 1600 },
    });
    expect(periodOf(db)).toEqual({ p: 'basic', s: START, e: END });
    h.claimFindFirst.mockResolvedValueOnce({ amountMinor: 1600, createdAt: sent } as never);
    await recordManualPayment(input({ now, amountMinor: 1600 }));
    expect(periodOf(db)).toEqual({ p: 'growth', s: START, e: END });
  });

  it('a second claim for the same difference is refused once the first is approved', async () => {
    const db = world();
    paidBasic(db);
    h.claimFindFirst.mockResolvedValueOnce(sentBefore());
    await recordManualPayment(input());
    h.claimFindFirst.mockResolvedValueOnce(sentBefore());
    await expect(recordManualPayment(input({ reference: '99999999999' }))).rejects.toMatchObject({
      code: 'AMOUNT_MISMATCH',
      details: { expectedAmountMinor: 5000 },
    });
    expect(periodOf(db)).toEqual({ p: 'growth', s: START, e: END });
  });

  it('two approvals at the same moment buy one upgrade, never a month on top', async () => {
    const db = world();
    paidBasic(db);
    h.claimFindFirst.mockResolvedValueOnce(sentBefore()).mockResolvedValueOnce(sentBefore());
    const out = await Promise.allSettled([
      recordManualPayment(input()),
      recordManualPayment(input({ reference: '99999999999' })),
    ]);
    expect(out.filter(o => o.status === 'fulfilled')).toHaveLength(1);
    expect(periodOf(db)).toEqual({ p: 'growth', s: START, e: END });
  });

  it('the base payment refunded after the claim was sent: the old difference is not enough', async () => {
    const db = world();
    paidBasic(db);
    db.prepare(
      `INSERT INTO billing_events (id, store_id, subscription_id, type, plan_code, amount_minor, provider, idempotency_key, status, related_event_id, created_at, updated_at) VALUES ('r0', ?, 's', 'refund', 'basic', 2000, 'manual', 'refund:e0', 'succeeded', 'e0', ?, ?)`
    ).run(A, NOW.getTime() - 1000, NOW.getTime() - 1000);
    h.claimFindFirst.mockResolvedValueOnce(sentBefore());
    await expect(recordManualPayment(input())).rejects.toMatchObject({ code: 'AMOUNT_MISMATCH' });
    expect(periodOf(db)).toEqual({ p: 'basic', s: START, e: END });
  });

  // a card event is written when the attempt STARTS and flipped when the money arrives
  it('a card payment started before the claim and settled after it uses up the difference', async () => {
    const db = world();
    paidBasic(db);
    db.prepare(
      `INSERT INTO billing_events (id, store_id, subscription_id, type, plan_code, billing_interval, for_period_end, amount_minor, provider, idempotency_key, status, created_at, updated_at) VALUES ('c1', ?, 's', 'upgrade', 'growth', 'monthly', ?, 1500, 'kashier', 'upgrade:c1', 'succeeded', ?, ?)`
    ).run(A, END, NOW.getTime() - 120_000, NOW.getTime() - 1000);
    db.prepare("UPDATE store_subscriptions SET plan_code = 'growth' WHERE store_id = ?").run(A);
    h.claimFindFirst.mockResolvedValueOnce(sentBefore());
    await expect(recordManualPayment(input())).rejects.toMatchObject({
      code: 'AMOUNT_MISMATCH',
      details: { expectedAmountMinor: 5000 },
    });
    expect(periodOf(db)).toEqual({ p: 'growth', s: START, e: END });
  });

  it('a plan assigned without money while the claim waits uses up the difference', async () => {
    const db = world();
    paidBasic(db);
    db.prepare(
      "UPDATE store_subscriptions SET plan_code = 'growth', updated_at = ? WHERE store_id = ?"
    ).run(NOW.getTime() - 1000, A);
    h.claimFindFirst.mockResolvedValueOnce(sentBefore());
    await expect(recordManualPayment(input())).rejects.toMatchObject({
      code: 'AMOUNT_MISMATCH',
      details: { expectedAmountMinor: 5000 },
    });
    expect(periodOf(db)).toEqual({ p: 'growth', s: START, e: END });
  });

  it('an explicit period does not make a used difference enough', async () => {
    const db = world();
    paidBasic(db);
    await recordManualPayment(input());
    h.claimFindFirst.mockResolvedValueOnce(sentBefore());
    await expect(
      recordManualPayment(
        input({
          reference: '99999999999',
          periodStart: new Date(END),
          periodEnd: new Date(Date.UTC(2027, 0, 1)),
        })
      )
    ).rejects.toMatchObject({ code: 'AMOUNT_MISMATCH', details: { expectedAmountMinor: 5000 } });
  });

  it('a full price paid for a higher plan inside a paid period buys a full month from the approval', async () => {
    const db = world();
    paidBasic(db);
    h.claimFindFirst.mockResolvedValueOnce({ amountMinor: 5000, createdAt: NOW } as never);
    await recordManualPayment(input({ amountMinor: 5000 }));
    expect(periodOf(db)).toEqual({
      p: 'growth',
      s: NOW.getTime(),
      e: Date.UTC(2026, 11, 16, 12),
    });
  });

  it('a period paid for early is credited: the upgrade is the difference, not the full price', async () => {
    const db = world();
    paidBasic(db, START - 6 * 86_400_000); // renewed six days before the period began
    await recordManualPayment(input());
    expect(periodOf(db)).toEqual({ p: 'growth', s: START, e: END });
  });

  // The review queue and the automatic confirmation read these terms; the approval above reads the same function.
  it('a waiting difference claim: quoted 1500 whatever it says it is for, and the period is kept', async () => {
    paidBasic(world());
    const sub = {
      planCode: 'basic',
      status: 'active',
      billingInterval: 'monthly',
      currentPeriodStart: new Date(START),
      currentPeriodEnd: new Date(END),
      trialEndsAt: null,
    };
    for (const amountMinor of [1500, 1]) {
      const terms = await claimTerms({
        storeId: A,
        sub,
        planCode: 'growth',
        interval: 'monthly',
        newPriceMinor: 5000,
        now: NOW,
        claim: { amountMinor, createdAt: NOW },
      });
      // below the quoted difference the difference is what is owed, so the approval warns
      expect(terms).toMatchObject({
        expectedAmountMinor: 1500,
        quotedMinor: 1500,
        prorated: true,
      });
      expect(terms.periodEnd.getTime()).toBe(END);
    }
  });

  it('a lapsed period keeps the old rule: the full price', async () => {
    const db = world();
    paidBasic(db);
    await expect(
      recordManualPayment(input({ now: new Date('2026-12-05T00:00:00Z') }))
    ).rejects.toMatchObject({ code: 'AMOUNT_MISMATCH', details: { expectedAmountMinor: 5000 } });
  });
});
