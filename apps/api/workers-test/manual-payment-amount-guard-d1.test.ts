/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * BILLING-AMOUNT-GUARD-1 and the pending-interval clears, on workerd, the BUILT Worker and the real platform D1 schema (Rule M11; the
 * node twins are tests/unit/platform-manual-payment-d1.test.ts and out-of-band-refund-revokes.test.ts, which mock the database). Over
 * HTTP, asserted on the D1 rows:
 *   - a manual payment whose amount is not what the payment was quoted at (the plan price, or the stored claim's amount) is refused
 *     409 AMOUNT_MISMATCH with the expected amount, and NOTHING is written;
 *   - the exact amount is recorded; a replay of a recorded payment is a duplicate (never a 409) even after the price moved;
 *   - an operator who states a reason records a different amount, and the reason lands in the ledger row;
 *   - a pending claim's amount is the expected amount (what the merchant was told), not the list price;
 *   - an explicit operator period is paid per interval it spans (12 months at the 1-month price is refused, 12x is recorded,
 *     over 120 intervals is 400, a one-interval claim cannot pay for more);
 *   - an admin plan assignment, and a cancel that downgrades a past-due store to free, both clear `pending_billing_interval`.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState, identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const BASE = 'https://api.ebda.app/api/v1';
let ip = 0;
const call = (method: string, path: string, token: string, body?: unknown) =>
  e.API.fetch(BASE + path, {
    method,
    headers: {
      'cf-connecting-ip': `10.9.3.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
interface Body {
  success: boolean;
  data: { duplicate?: boolean; billingEventId?: string; mode?: string };
  error?: {
    code: string;
    details?: { expectedAmountMinor?: number; amountMinor?: number; periodIntervals?: number };
  };
}
const json = async (r: Response) => (await r.json()) as Body;

const PLAN = DEFAULT_PLAN_SEEDS.find(p => p.code === 'growth')!;
const PRICE = PLAN.priceMonthlyMinor!; // Ebda VAT is off (no ebda.vat setting), so the expected total is the list price
let storeId = '';
let su = '';
let owner = '';
let seq = 0;
const ref = () => `7${String(10_000_000_000 + ++seq * 7919)}`.slice(0, 12);

const one = async <T>(sql: string, ...p: unknown[]) =>
  (await e.PLATFORM_DB.prepare(sql)
    .bind(...p)
    .first()) as T;
const countOf = async (sql: string, ...p: unknown[]) => (await one<{ n: number }>(sql, ...p)).n;
const ledgerFor = (reference: string) =>
  countOf(
    'SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND idempotency_key = ?2',
    storeId,
    `manual:instapay:${reference}`
  );
const sub = () =>
  one<{ plan_code: string; status: string; pending_billing_interval: string | null }>(
    'SELECT plan_code, status, pending_billing_interval FROM store_subscriptions WHERE store_id = ?1',
    storeId
  );
const pay = (reference: string, amountMinor: number, extra: Record<string, unknown> = {}) =>
  call('POST', `/admin/stores/${storeId}/manual-payment`, su, {
    planCode: 'growth',
    interval: 'monthly',
    amountMinor,
    method: 'instapay',
    reference,
    paidAt: new Date().toISOString(),
    ...extra,
  });

describe.skipIf(e.E2E_DB === '1')('manual payment amount guard on workerd + D1', () => {
  it('fixture: a DO store, the plan seeds, a super admin and a store owner', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await e.PLATFORM_DB.prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
      )
        .bind(
          `plan-${p.code}`,
          p.code,
          p.nameEn,
          p.nameAr,
          p.featureTier,
          JSON.stringify(p.limits),
          p.priceMonthlyMinor,
          p.priceYearlyMinor
        )
        .run();
    for (const [i, k] of [
      'platform_cutover.billing',
      'platform_cutover.access',
      'platform_cutover.platform',
      'platform_cutover.inbox',
      'platform_cutover.ai-usage',
      'platform_cutover.analytics',
      'platform_cutover.payments',
      'platform_cutover.ops',
      'platform_cutover.audit',
      'customer_auth_cutover.__all',
    ].entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`amg-marker-${i}`, k)
        .run();
    const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({ ownerId: 'owner-amg', name: 'Guard Shop', slug: 'guard-shop' }),
    });
    expect(made.status).toBe(200);
    storeId = ((await made.json()) as { id: string }).id;
    for (const u of ['super-amg', 'owner-amg'])
      await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
    su = await identityAccessToken({ sub: 'super-amg', stores: [], pa: 'super_admin' });
    owner = await accessToken({
      userId: 'owner-amg',
      jti: 'j-amg-o',
      role: 'store_admin',
      storeId,
    });
    expect(PRICE).toBeGreaterThan(1000);
  });

  it('REFUSED: an amount that is not the plan price is 409 AMOUNT_MISMATCH with the expected amount, and nothing is written', async () => {
    const reference = ref();
    const before = await sub();
    const r = await pay(reference, PRICE - 1000);
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(409);
    expect(body.error?.code).toBe('AMOUNT_MISMATCH');
    expect(body.error?.details).toEqual({
      expectedAmountMinor: PRICE,
      amountMinor: PRICE - 1000,
    });
    expect(await ledgerFor(reference)).toBe(0);
    expect(await sub()).toEqual(before ?? null);
  });

  const exactRef = ref();
  it('EXACT: the server total is recorded as one succeeded ledger row and the plan is on', async () => {
    const r = await pay(exactRef, PRICE);
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(201);
    expect(await ledgerFor(exactRef)).toBe(1);
    const row = await one<{ amount_minor: number; status: string }>(
      'SELECT amount_minor, status FROM billing_events WHERE store_id = ?1 AND idempotency_key = ?2',
      storeId,
      `manual:instapay:${exactRef}`
    );
    expect(row).toEqual({ amount_minor: PRICE, status: 'succeeded' });
    expect((await sub())?.plan_code).toBe('growth');
  });

  it('REPLAY: the same payment again after the price MOVED is a duplicate (200), never a 409, and no second row', async () => {
    await e.PLATFORM_DB.prepare(
      "UPDATE plans SET price_monthly_minor = price_monthly_minor + 1000 WHERE code = 'growth'"
    ).run();
    try {
      const r = await pay(exactRef, PRICE);
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(body.data.duplicate).toBe(true);
      expect(await ledgerFor(exactRef)).toBe(1);
    } finally {
      await e.PLATFORM_DB.prepare(
        "UPDATE plans SET price_monthly_minor = price_monthly_minor - 1000 WHERE code = 'growth'"
      ).run();
    }
  });

  it('OVERRIDE: with a stated reason a different amount is recorded, and the expected amount and the reason land in the ledger row', async () => {
    const reference = ref();
    const r = await pay(reference, PRICE - 1000, {
      overrideAmountReason: 'partial transfer, balance settled in cash',
    });
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(201);
    const row = await one<{ amount_minor: number; raw: string }>(
      'SELECT amount_minor, raw FROM billing_events WHERE store_id = ?1 AND idempotency_key = ?2',
      storeId,
      `manual:instapay:${reference}`
    );
    expect(row.amount_minor).toBe(PRICE - 1000); // what was actually received
    const raw = JSON.parse(row.raw) as Record<string, unknown>;
    expect(raw.expectedAmountMinor).toBe(PRICE);
    expect(raw.amountOverrideReason).toBe('partial transfer, balance settled in cash');
  });

  it('CLAIM AMOUNT: a pending claim for the reference makes ITS amount the expected one, not the list price', async () => {
    const reference = ref();
    const claimAmount = PRICE - 2500;
    await e.PLATFORM_DB.prepare(
      `INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, payment_reference, payer_reference)
       VALUES (?1, ?2, 'growth', 'monthly', ?3, ?4, ?5)`
    )
      .bind(crypto.randomUUID(), storeId, claimAmount, `pr-${reference}`, reference)
      .run();
    // typing the list price is now the WRONG number
    const wrong = await pay(reference, PRICE);
    expect(wrong.status).toBe(409);
    expect((await json(wrong)).error?.details).toEqual({
      expectedAmountMinor: claimAmount,
      amountMinor: PRICE,
    });
    expect(await ledgerFor(reference)).toBe(0);
    // the claim's amount is the right one
    const ok = await pay(reference, claimAmount);
    expect(ok.status, JSON.stringify(await json(ok))).toBe(201);
    expect(await ledgerFor(reference)).toBe(1);
  });

  // PERIOD-INTERVALS-1: an explicit operator period is paid for per interval it spans, counted from where paid time resumes.
  describe('explicit period', () => {
    const DAY = 86_400_000;
    // 345 days is more than 11 and less than 12 calendar months whatever the month lengths: always 12 intervals
    const twelve = () => {
      const start = new Date();
      return {
        periodStart: start.toISOString(),
        periodEnd: new Date(+start + 345 * DAY).toISOString(),
      };
    };
    const resumeNow = () =>
      e.PLATFORM_DB.prepare(
        'UPDATE store_subscriptions SET current_period_end = ?2 WHERE store_id = ?1'
      )
        .bind(storeId, new Date(Date.now() - 30 * DAY).toISOString())
        .run();

    it('REFUSED: 12 months of paid time at the 1-month price is 409 AMOUNT_MISMATCH (12 intervals), and nothing is written', async () => {
      await resumeNow();
      const reference = ref();
      const before = await sub();
      const r = await pay(reference, PRICE, twelve());
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(body.error?.code).toBe('AMOUNT_MISMATCH');
      expect(body.error?.details).toEqual({
        expectedAmountMinor: PRICE * 12,
        amountMinor: PRICE,
        periodIntervals: 12,
      });
      expect(await ledgerFor(reference)).toBe(0);
      expect(await sub()).toEqual(before);
    });

    it('EXACT: 12 times the price records ONE ledger row with the intervals it paid for', async () => {
      await resumeNow();
      const reference = ref();
      const r = await pay(reference, PRICE * 12, twelve());
      expect(r.status, JSON.stringify(await json(r))).toBe(201);
      expect(await ledgerFor(reference)).toBe(1);
      const row = await one<{ amount_minor: number; raw: string }>(
        'SELECT amount_minor, raw FROM billing_events WHERE store_id = ?1 AND idempotency_key = ?2',
        storeId,
        `manual:instapay:${reference}`
      );
      expect(row.amount_minor).toBe(PRICE * 12);
      expect((JSON.parse(row.raw) as { periodIntervals: number }).periodIntervals).toBe(12);
    });

    it('OVERRIDE: the 1-month price over 12 months is recorded when a reason is stated, and the expected total lands in the ledger row', async () => {
      await resumeNow();
      const reference = ref();
      const r = await pay(reference, PRICE, {
        ...twelve(),
        overrideAmountReason: 'annual deal agreed with the owner, balance paid in cash',
      });
      expect(r.status, JSON.stringify(await json(r))).toBe(201);
      const row = await one<{ raw: string }>(
        'SELECT raw FROM billing_events WHERE store_id = ?1 AND idempotency_key = ?2',
        storeId,
        `manual:instapay:${reference}`
      );
      const raw = JSON.parse(row.raw) as Record<string, unknown>;
      expect(raw.expectedAmountMinor).toBe(PRICE * 12);
      expect(raw.amountOverrideReason).toBe(
        'annual deal agreed with the owner, balance paid in cash'
      );
    });

    it('TOLERANCE (PERIOD-TOLERANCE-1): "a month" of 30 days is one interval at the 1-month price', async () => {
      await resumeNow();
      const reference = ref();
      const start = new Date();
      const r = await pay(reference, PRICE, {
        periodStart: start.toISOString(),
        periodEnd: new Date(+start + 30 * DAY).toISOString(),
      });
      expect(r.status, JSON.stringify(await json(r))).toBe(201);
      expect(await ledgerFor(reference)).toBe(1);
    });

    // FIXED DATES (no wall clock): paid time RESUMES at the subscription's current paid end when that is in the future, so seeding
    // it on Jan 31 2041 pins `rule.periodStart` whatever day the suite runs (Feb 2041 has 28 days, so Jan 31 + 1 month = Feb 28).
    const resumeAt = (iso: string) =>
      e.PLATFORM_DB.prepare(
        'UPDATE store_subscriptions SET current_period_end = ?2 WHERE store_id = ?1'
      )
        .bind(storeId, iso)
        .run();
    const JAN31 = '2041-01-31T00:00:00.000Z';

    it('TOLERANCE (fixed dates): Jan 31 + 30 days (Mar 2) is one interval, so the 1-month price is recorded', async () => {
      await resumeAt(JAN31);
      const reference = ref();
      const r = await pay(reference, PRICE, {
        periodStart: JAN31,
        periodEnd: '2041-03-02T00:00:00.000Z',
      });
      expect(r.status, JSON.stringify(await json(r))).toBe(201);
      expect(await ledgerFor(reference)).toBe(1);
    });

    it('TOLERANCE (fixed dates): Mar 3 (Feb 28 + 3 days) is still one interval; Mar 4 (+4 days) is two and the 1-month price is refused', async () => {
      await resumeAt(JAN31);
      const edge = ref();
      const ok = await pay(edge, PRICE, {
        periodStart: JAN31,
        periodEnd: '2041-03-03T00:00:00.000Z',
      });
      expect(ok.status, JSON.stringify(await json(ok))).toBe(201);
      expect(await ledgerFor(edge)).toBe(1);
      await resumeAt(JAN31);
      const over = ref();
      const r = await pay(over, PRICE, {
        periodStart: JAN31,
        periodEnd: '2041-03-04T00:00:00.000Z',
      });
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(body.error?.details).toEqual({
        expectedAmountMinor: PRICE * 2,
        amountMinor: PRICE,
        periodIntervals: 2,
      });
      expect(await ledgerFor(over)).toBe(0);
    });

    it('TOLERANCE: 36 days is past the 3-day tolerance in every month, so it is 2 intervals and the 1-month price is refused', async () => {
      await resumeNow();
      const reference = ref();
      const start = new Date();
      const r = await pay(reference, PRICE, {
        periodStart: start.toISOString(),
        periodEnd: new Date(+start + 36 * DAY).toISOString(),
      });
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(body.error?.details).toEqual({
        expectedAmountMinor: PRICE * 2,
        amountMinor: PRICE,
        periodIntervals: 2,
      });
      expect(await ledgerFor(reference)).toBe(0);
    });

    it('CAP: a period of more than 120 intervals is 400 INVALID_PERIOD, even with a reason, and nothing is written', async () => {
      await resumeNow();
      const reference = ref();
      const start = new Date();
      const r = await pay(reference, PRICE, {
        periodStart: start.toISOString(),
        periodEnd: new Date(+start + 11 * 365 * DAY).toISOString(),
        overrideAmountReason: 'a typo that must not become a decade of access',
      });
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(body.error?.code).toBe('INVALID_PERIOD');
      expect(await ledgerFor(reference)).toBe(0);
    });

    // A claim fixes BOTH amount and period: what the merchant was quoted for ONE interval of the claim's own billing interval.
    const claimFor = async (reference: string, amount: number, interval = 'monthly') =>
      e.PLATFORM_DB.prepare(
        `INSERT INTO manual_payment_claims (id, store_id, plan_code, billing_interval, amount_minor, payment_reference, payer_reference)
         VALUES (?1, ?2, 'growth', ?6, ?3, ?4, ?5)`
      )
        .bind(crypto.randomUUID(), storeId, amount, `pr-${reference}`, reference, interval)
        .run();

    it('CLAIM + MATCHING PERIOD: a claim with its own one-interval period is recorded, one ledger row, no 409', async () => {
      await resumeNow();
      const reference = ref();
      const claimAmount = PRICE - 2500;
      await claimFor(reference, claimAmount);
      const start = new Date();
      const r = await pay(reference, claimAmount, {
        periodStart: start.toISOString(),
        periodEnd: new Date(+start + 25 * DAY).toISOString(),
      });
      expect(r.status, JSON.stringify(await json(r))).toBe(201);
      expect(await ledgerFor(reference)).toBe(1);
    });

    it('CLAIM + LONGER PERIOD: a 12-month period on a one-interval claim is 409 PERIOD_NOT_IN_CLAIM and nothing is written', async () => {
      await resumeNow();
      const reference = ref();
      const claimAmount = PRICE - 2500;
      await claimFor(reference, claimAmount);
      const before = await sub();
      const r = await pay(reference, claimAmount, twelve());
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(body.error?.code).toBe('PERIOD_NOT_IN_CLAIM');
      expect(await ledgerFor(reference)).toBe(0);
      expect(await sub()).toEqual(before);
    });

    it('CLAIM + LONGER PERIOD: the amount override reason does NOT lift the period refusal (a different period needs a new claim)', async () => {
      await resumeNow();
      const reference = ref();
      const claimAmount = PRICE - 2500;
      await claimFor(reference, claimAmount);
      const r = await pay(reference, claimAmount * 12, {
        ...twelve(),
        overrideAmountReason: 'owner prepaid a year in cash, please record it',
      });
      const body = await json(r);
      expect(r.status, JSON.stringify(body)).toBe(409);
      expect(body.error?.code).toBe('PERIOD_NOT_IN_CLAIM');
      expect(await ledgerFor(reference)).toBe(0);
    });

    it('CLAIM INTERVAL IS THE UNIT: a yearly claim with a 345-day period is one interval, recorded at the claim amount', async () => {
      await resumeNow();
      const reference = ref();
      const yearlyAmount = PRICE * 10;
      await claimFor(reference, yearlyAmount, 'yearly');
      const r = await pay(reference, yearlyAmount, twelve());
      expect(r.status, JSON.stringify(await json(r))).toBe(201);
      expect(await ledgerFor(reference)).toBe(1);
    });
  });

  it('ASSIGN PLAN: an admin plan assignment clears the pending billing interval', async () => {
    await e.PLATFORM_DB.prepare(
      "UPDATE store_subscriptions SET pending_billing_interval = 'yearly' WHERE store_id = ?1"
    )
      .bind(storeId)
      .run();
    expect((await sub())?.pending_billing_interval).toBe('yearly');
    const r = await call('PUT', `/admin/stores/${storeId}/subscription`, su, {
      planCode: 'growth',
      status: 'active',
    });
    expect(r.status, await r.clone().text()).toBe(200);
    expect((await sub())?.pending_billing_interval).toBeNull();
  });

  it('DOWNGRADE TO FREE: cancelling a past-due paid plan drops it to free at once and clears the pending billing interval', async () => {
    await e.PLATFORM_DB.prepare(
      "UPDATE store_subscriptions SET status = 'past_due', pending_billing_interval = 'yearly' WHERE store_id = ?1"
    )
      .bind(storeId)
      .run();
    const r = await call('POST', `/stores/${storeId}/billing/cancel`, owner, {});
    const body = await json(r);
    expect(r.status, JSON.stringify(body)).toBe(200);
    expect(body.data.mode).toBe('immediate');
    const s = await sub();
    expect(s?.plan_code).toBe('free');
    expect(s?.pending_billing_interval).toBeNull();
  });
});
