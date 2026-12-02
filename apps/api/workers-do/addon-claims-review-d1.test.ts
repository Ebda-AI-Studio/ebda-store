import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { rejectClaim, submitSubscriptionReceipt } from '../src/services/billing/account.service';
import { approveAddonClaim } from '../src/services/billing/addon-instapay';

// The approval re-quotes the add-on first, and the quote reads the owner's e-mail from the identity service, which this lane does
// not run. Only that PRICE step is stood in for (the same total the receipt was filed at); every claim read and write below is the
// real service on the real D1.
vi.mock('../src/services/billing/addons.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  quoteAddon: async () => ({ amount: { totalMinor: 5000 } }),
}));
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';

// Reject vs approve on an add-on claim, on workerd + the REAL platform D1 (Rule M11; the node twin is
// tests/unit/addon-claim-reject-guard.test.ts, which mocks the repo). An approval takes the claim first (`reviewed_by` set while the claim
// is still `pending`); a reject only acts on a claim nobody has taken, with one compare-and-set. Two threads cannot be timed to meet on a
// real database, so the interleave is made exact: the D1 binding the service writes through is wrapped, and just BEFORE the reject's own
// UPDATE statement runs, an approval takes the claim. The reject must then match nothing (409 CLAIM_NOT_PENDING) and leave the claim pending.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };
const NOW = new Date('2027-03-01T10:00:00.000Z');
const SKU = 'addon:feature:inventory.barcode';
let seq = 0;
const next = () => ++seq;
let beforeRejectWrite: null | (() => Promise<void>) = null;

/** the same database, except an armed hook runs once before the first UPDATE of manual_payment_claims */
const hooked = new Proxy(e.PLATFORM_DB, {
  get(target, prop) {
    if (prop !== 'prepare') {
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    }
    return (sql: string) => {
      const stmt = target.prepare(sql);
      if (!beforeRejectWrite || !/^\s*UPDATE\s+"?manual_payment_claims"?/i.test(sql)) return stmt;
      return new Proxy(stmt, {
        get(s, p) {
          const v = Reflect.get(s, p, s);
          if (p === 'bind')
            return (...a: unknown[]) => {
              const bound = (v as (...x: unknown[]) => D1PreparedStatement).apply(s, a);
              const hook = beforeRejectWrite;
              beforeRejectWrite = null; // once
              return hook
                ? new Proxy(bound, {
                    get(b, q) {
                      const bv = Reflect.get(b, q, b);
                      if (q === 'run' || q === 'all' || q === 'first')
                        return async (...x: unknown[]) => {
                          await hook();
                          return (bv as (...y: unknown[]) => Promise<unknown>).apply(b, x);
                        };
                      return typeof bv === 'function' ? bv.bind(b) : bv;
                    },
                  })
                : bound;
            };
          return typeof v === 'function' ? v.bind(s) : v;
        },
      });
    };
  },
}) as D1Database;

async function store() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, plan, storage_backend) VALUES (?1, ?1, ?1, ?2, 'starter', 'do')"
  )
    .bind(id, `owner-${next()}`)
    .run();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO store_subscriptions (id, store_id, plan_code, status) VALUES (?1, ?2, 'basic', 'active')"
  )
    .bind(crypto.randomUUID(), id)
    .run();
  return id;
}
async function pendingClaim(storeId: string) {
  const receiptId = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    `INSERT INTO instapay_receipts (id, store_id, kind, storage_key, mime_type, size_bytes, sha256)
     VALUES (?1, ?2, 'subscription', ?3, 'image/png', 10, ?4)`
  )
    .bind(
      receiptId,
      storeId,
      `stores/${storeId}/instapay-receipts/${receiptId}.png`,
      `sha-${receiptId}`
    )
    .run();
  const out = await submitSubscriptionReceipt({
    storeId,
    receiptId,
    fields: {
      amountMinor: 5000,
      reference: String(500_000_000_000 + next() * 7919),
      transferDate: '2027-03-01',
      transferTime: '11:00',
      payerName: 'Test Payer',
      payerAddress: null,
      payerMobile: null,
      payerBank: null,
      receiverName: null,
      receiverHandle: null,
      receiverMobile: null,
      note: null,
    } as never,
    addon: { planCode: SKU, amountMinor: 5000 },
    now: NOW,
  });
  return out.claim.id;
}
const claim = async (id: string) =>
  (await e.PLATFORM_DB.prepare(
    'SELECT status, reviewed_by FROM manual_payment_claims WHERE id = ?1'
  )
    .bind(id)
    .first()) as { status: string; reviewed_by: string | null };

describe('add-on claim: reject never acts under an approval (platform D1)', () => {
  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    // the approval re-quotes the add-on for the store, which resolves the store's plan from its subscription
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

  it('an untouched pending claim is rejected', async () => {
    const s = await store();
    const id = await pendingClaim(s);
    await rejectClaim({ storeId: s, claimId: id, note: 'not received', actorId: 'admin-2' });
    expect(await claim(id)).toEqual({ status: 'rejected', reviewed_by: 'admin-2' });
  });

  it('an approval that takes the claim between the reject read and its write wins: the reject matches nothing', async () => {
    const s = await store();
    const id = await pendingClaim(s);
    setCfBindings({ ...(e as object), PLATFORM_DB: hooked } as unknown as CfBindings);
    beforeRejectWrite = async () => {
      await e.PLATFORM_DB.prepare(
        "UPDATE manual_payment_claims SET reviewed_by = 'admin-1' WHERE id = ?1"
      )
        .bind(id)
        .run();
    };
    try {
      await expect(
        rejectClaim({ storeId: s, claimId: id, note: 'not received', actorId: 'admin-2' })
      ).rejects.toMatchObject({ statusCode: 409, code: 'CLAIM_NOT_PENDING' });
      expect(beforeRejectWrite).toBeNull(); // the hook really ran, once, before the reject's write
    } finally {
      beforeRejectWrite = null;
      setCfBindings(e as unknown as CfBindings);
    }
    expect(await claim(id)).toEqual({ status: 'pending', reviewed_by: 'admin-1' });
  });

  it('a reject that wins between the approval read and its take wins: the approval is refused and NOTHING is granted', async () => {
    const s = await store();
    const id = await pendingClaim(s);
    setCfBindings({ ...(e as object), PLATFORM_DB: hooked } as unknown as CfBindings);
    beforeRejectWrite = async () => {
      // the reject's decision lands just before the approval's own take
      await e.PLATFORM_DB.prepare(
        "UPDATE manual_payment_claims SET status = 'rejected', review_note = 'not received' WHERE id = ?1"
      )
        .bind(id)
        .run();
    };
    try {
      await expect(
        approveAddonClaim({ storeId: s, claimId: id, actorId: 'admin-1' })
      ).rejects.toMatchObject({ statusCode: 409, code: 'CLAIM_NOT_PENDING' });
      expect(beforeRejectWrite).toBeNull(); // the hook really ran, once, before the approval's take
    } finally {
      beforeRejectWrite = null;
      setCfBindings(e as unknown as CfBindings);
    }
    // still rejected, no reviewer stamped over the reject, no ledger row, no term
    expect(await claim(id)).toEqual({ status: 'rejected', reviewed_by: null });
    expect(
      (
        (await e.PLATFORM_DB.prepare(
          'SELECT COUNT(*) AS n FROM billing_events WHERE store_id = ?1 AND plan_code = ?2'
        )
          .bind(s, SKU)
          .first()) as { n: number }
      ).n
    ).toBe(0);
  });
});
