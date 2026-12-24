/**
 * A referral pays two stores, and the InstaPay auto-confirm job runs under the PAYING store's scope. The D1 tenant scope
 * (D1-SCOPE-1) refuses another store's rows there, so the referrer's month must be valued and applied in the referrer's own scope.
 * Mutation: call `fn` directly in `inOwnTx` (services/billing/grants.service.ts) and the first test goes red.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import {
  createPostgresRemovedClient,
  prisma,
  runInStoreScope,
  runWithRequestDb,
} from '@ebda/database';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { awardGrantsAfterPayment } from '../src/services/billing/grants.service';

const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const onWorker = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);
const PERIOD_END = Date.UTC(2027, 0, 15, 12);
const ONE_MONTH_LATER = Date.UTC(2027, 1, 15, 12);
const growth = DEFAULT_PLAN_SEEDS.find(p => p.code === 'growth')!;

async function makeStore() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, status, storage_backend) VALUES (?1, ?1, ?1, ?2, 'active', 'do')"
  )
    .bind(id, crypto.randomUUID())
    .run();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO store_subscriptions (id, store_id, plan_code, status, current_period_end) VALUES (?1, ?2, 'growth', 'active', ?3)"
  )
    .bind(crypto.randomUUID(), id, PERIOD_END)
    .run();
  return id;
}

/** A store that was referred and has just made its first plan payment. */
async function referredAndPaid() {
  const [paying, referrer] = [await makeStore(), await makeStore()];
  await e.PLATFORM_DB.prepare(
    'INSERT INTO billing_referrals (referred_store_id, referrer_store_id) VALUES (?1, ?2)'
  )
    .bind(paying, referrer)
    .run();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO billing_events (id, store_id, type, plan_code, billing_interval, amount_minor, provider, idempotency_key, status) VALUES (?1, ?2, 'manual_payment', 'growth', 'monthly', ?3, 'instapay', ?1, 'succeeded')"
  )
    .bind(crypto.randomUUID(), paying, growth.priceMonthlyMinor)
    .run();
  return { paying, referrer };
}

const grantsOf = async (store: string) =>
  (
    await e.PLATFORM_DB.prepare(
      'SELECT kind, status, value_minor FROM billing_grants WHERE beneficiary_id = ?1 ORDER BY kind'
    )
      .bind(store)
      .all<{ kind: string; status: string; value_minor: number }>()
  ).results;
const periodEnd = async (store: string) =>
  (await e.PLATFORM_DB.prepare(
    'SELECT current_period_end AS t FROM store_subscriptions WHERE store_id = ?1'
  )
    .bind(store)
    .first<{ t: number }>())!.t;

describe("a referral payment confirmed under the paying store's scope", () => {
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const [i, family] of ['billing', 'access', 'platform'].entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`referral-scope-marker-${i}`, `platform_cutover.${family}`)
        .run();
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
  });

  it('gives the referrer its free month, valued at its own plan, and the paying store its own', async () => {
    const { paying, referrer } = await referredAndPaid();
    await onWorker(() => runInStoreScope(paying, () => awardGrantsAfterPayment(paying)));

    expect(await grantsOf(referrer)).toEqual([
      { kind: 'referral_referrer', status: 'applied', value_minor: growth.priceMonthlyMinor },
    ]);
    expect(await periodEnd(referrer)).toBe(ONE_MONTH_LATER);
    const own = await grantsOf(paying);
    expect(own.map(g => g.kind)).toContain('referral_referred');
    expect(own.every(g => g.status === 'applied')).toBe(true);
    expect(await periodEnd(paying)).toBeGreaterThan(PERIOD_END);
  });

  it('a replay grants nothing twice, and the paying store still cannot read the referrer directly', async () => {
    const { paying, referrer } = await referredAndPaid();
    for (let i = 0; i < 2; i++)
      await onWorker(() => runInStoreScope(paying, () => awardGrantsAfterPayment(paying)));
    expect(await grantsOf(referrer)).toHaveLength(1);
    expect(await periodEnd(referrer)).toBe(ONE_MONTH_LATER);
    await expect(
      onWorker(() =>
        runInStoreScope(paying, () =>
          prisma.storeSubscription.findUnique({ where: { storeId: referrer } })
        )
      )
    ).rejects.toThrow(/cross-store/);
  });
});
