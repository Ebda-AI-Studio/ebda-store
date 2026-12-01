import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { renewDueAddons } from '../src/services/billing/addon-renewal';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { redis } from '../src/services/redis.service';
import { encryption } from '../src/services/encryption.service';

// Add-on renewal (Ruling ADDON-RENEW-1) on workerd + the REAL platform D1 schema (Rule M11; the node twins are
// tests/unit/self-service-billing-addons-review.test.ts, which mock the ledger). `renewDueAddons` runs unmocked against D1.
// This file proves the NO-CHARGE rules, the ones that protect the merchant's card:
//   - an InstaPay term is never renewed (nothing can be charged), a cancelled term is never renewed;
//   - a price that moved since consent, a card-less store, and a missing PROOF of the heads-up notice all mean NO charge;
//   - the one term is attempted once per term end (the ledger key).
// The notice record is the Worker's real Redis surface (`CfRedis`: the AuthState DO plus KV, `redis.connect()` as the Worker entry
// does), so the positive path runs for real too: the first run only announces, a LATER run charges the agreed amount once. The
// no-charge cases run the renewal twice, so the notice proof exists and it is the named rule alone that stops the charge.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const NOW = new Date('2027-03-01T10:00:00.000Z');
const DAY = 86_400_000;
const SKU = 'feature:inventory.barcode'; // a professional-tier feature: a starter store can buy it
const PLAN = `addon:${SKU}`;
const PRICE = 19_900; // net piastres; the platform VAT is off in this file, so the charge total equals it
let seq = 0;
const uid = (l: string) => `${l}-${++seq}`;

const provider = {
  name: 'fake',
  chargeSavedCard: vi.fn(async () => ({
    status: 'succeeded' as const,
    chargeId: 'ch_renew_1',
    raw: {},
    amountMinor: PRICE,
    currency: 'EGP',
  })),
};

async function store(plan = 'starter') {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, plan, storage_backend) VALUES (?1, ?1, ?1, ?2, ?3, 'do')"
  )
    .bind(id, uid('owner'), plan)
    .run();
  return id;
}
/** a saved card on the subscription (encrypted the way the Worker stores it, decrypted at the charge) */
async function subscription(
  storeId: string,
  card: boolean | 'provider-only' = true,
  planCode = 'basic'
) {
  // the subscription's plan is what the feature map resolves from: 'basic' (Starter tier) does not hold the feature, 'business' does
  await e.PLATFORM_DB.prepare(
    `INSERT INTO store_subscriptions (id, store_id, plan_code, status, provider, provider_payment_method_ref)
     VALUES (?1, ?2, ?3, 'active', ?4, ?5)`
  )
    .bind(
      uid('sub'),
      storeId,
      planCode,
      card ? 'kashier' : null,
      card === true ? encryption.encrypt('card-token') : null // 'provider-only': a gateway is named but no card token is saved
    )
    .run();
}
/** a paid term that ends `endInDays` from NOW (negative = already ended) */
async function term(
  storeId: string,
  o: { provider?: string; amount?: number; endInDays?: number } = {}
) {
  const id = uid('ev');
  await e.PLATFORM_DB.prepare(
    `INSERT INTO billing_events (id, store_id, type, plan_code, amount_minor, provider, idempotency_key, status, for_period_end)
     VALUES (?1, ?2, 'upgrade', ?3, ?4, ?5, ?6, 'succeeded', ?7)`
  )
    .bind(
      id,
      storeId,
      PLAN,
      o.amount ?? PRICE,
      o.provider ?? 'kashier',
      `k-${id}`,
      NOW.getTime() + (o.endInDays ?? 0.5) * DAY
    )
    .run();
  return id;
}
const renewalRows = async (storeId: string) =>
  (
    (await e.PLATFORM_DB.prepare(
      "SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND idempotency_key LIKE 'addon-renew:%'"
    )
      .bind(storeId)
      .first()) as { n: number }
  ).n;
/** run the renewal TWICE (a notice, then the charge run) and assert NOTHING was charged for this store */
async function noCharge(storeId: string) {
  provider.chargeSavedCard.mockClear();
  await renewDueAddons(NOW, provider as never);
  await renewDueAddons(NOW, provider as never);
  expect(provider.chargeSavedCard).not.toHaveBeenCalled();
  expect(await renewalRows(storeId)).toBe(0);
}

describe('add-on renewal on the platform D1: no surprise charge', () => {
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await redis.connect(); // as the Worker entry does: the notice record lives on CfRedis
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

  it('an InstaPay term due now is NOT renewed: nothing is charged and no ledger row is written', async () => {
    const s = await store();
    await subscription(s);
    await term(s, { provider: 'instapay' });
    await noCharge(s);
  });

  it('a term the owner cancelled (a marker row on that term) is never renewed', async () => {
    const s = await store();
    await subscription(s);
    const t = await term(s);
    await e.PLATFORM_DB.prepare(
      `INSERT INTO billing_events (id, store_id, type, plan_code, amount_minor, provider, idempotency_key, status, related_event_id)
       VALUES (?1, ?2, 'upgrade', ?3, 0, 'system', ?4, 'succeeded', ?5)`
    )
      .bind(uid('mk'), s, `addon-cancel:${t}`, `addon-cancel:${t}:1`, t)
      .run();
    await noCharge(s);
  });

  it('a price that moved since the owner agreed is not charged (the agreed amount no longer matches the price)', async () => {
    const s = await store();
    await subscription(s);
    await term(s, { amount: PRICE - 1000 });
    await noCharge(s);
  });

  it('a store with no saved card is not charged', async () => {
    const s = await store();
    await subscription(s, false);
    await term(s);
    await noCharge(s);
  });

  it('a gateway is named but NO card token is saved: not charged (the token check alone must stop it)', async () => {
    const s = await store();
    await subscription(s, 'provider-only');
    await term(s);
    await noCharge(s);
  });

  it('NOTICE FIRST: the first run only announces; a LATER run charges the agreed amount, once; a third run charges nothing more', async () => {
    const s = await store();
    await subscription(s);
    await term(s, { endInDays: 0.5 });
    provider.chargeSavedCard.mockClear();
    await renewDueAddons(NOW, provider as never); // announces, never charges on the same run
    expect(provider.chargeSavedCard).not.toHaveBeenCalled();
    expect(await renewalRows(s)).toBe(0);
    await renewDueAddons(NOW, provider as never); // the notice is on record: charge the agreed amount
    expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
    expect(provider.chargeSavedCard.mock.calls[0]![0]).toMatchObject({ amountMinor: PRICE });
    expect(await renewalRows(s)).toBe(1);
    const row = (await e.PLATFORM_DB.prepare(
      "SELECT amount_minor, status, plan_code FROM billing_events WHERE store_id = ?1 AND idempotency_key LIKE 'addon-renew:%'"
    )
      .bind(s)
      .first()) as { amount_minor: number; status: string; plan_code: string };
    expect(row).toEqual({ amount_minor: PRICE, status: 'succeeded', plan_code: PLAN });
    await renewDueAddons(NOW, provider as never); // one attempt per (store, add-on, term end)
    expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
    expect(await renewalRows(s)).toBe(1);
  });

  it('a term still more than a day from its end is only announced, never charged, however often the run repeats', async () => {
    const s = await store();
    await subscription(s);
    await term(s, { endInDays: 2.5 });
    await noCharge(s);
  });

  it('a term that ended more than 3 days ago is a lapse: the merchant re-buys it, we never surprise-charge', async () => {
    const s = await store();
    await subscription(s);
    await term(s, { endInDays: -5 });
    await noCharge(s);
  });

  it('a Business store already has the feature in its plan: no charge', async () => {
    const s = await store('enterprise');
    await subscription(s, true, 'business');
    await term(s);
    await noCharge(s);
  });
});
