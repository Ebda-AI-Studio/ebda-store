/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Affiliate credit end to end on the production runtime (workerd + a Durable Object store per shop), through the real HTTP
 * routes, because the defect lived in the route (`POST /public/orders` dropped the referral code) and a DO-op test cannot go red
 * on it. The storefront sends `affiliateRef` ONLY after the shopper pressed Accept (Ruling CONSENT-AFFILIATE-1); the server
 * must hold even when the client lies:
 *   - a code with a clicked referral on THIS store, an approved affiliate: the order links it (clicked -> converted) and the
 *     delivered order pays the commission, integer piasters computed by the server from the order's own total;
 *   - no code (reject / no answer), a made-up code, a malformed code, a code of ANOTHER store, a suspended affiliate: the order
 *     is still placed (201) and nobody is credited;
 *   - the same code string in two stores credits only the store the order was placed in;
 *   - a duplicate submit (same Idempotency-Key) and a concurrent pair credit once.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/affiliate-order-credit-do.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState } from './helpers';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: {
    prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      mutate(storeId: string, m: unknown): Promise<DoAnswer>;
      query(storeId: string, q: unknown[]): Promise<DoAnswer>;
    };
  };
};

const BASE = 'https://api.ebda.app/api/v1';
const MARKER_KEYS = [
  'platform_cutover.billing',
  'platform_cutover.access',
  'platform_cutover.platform',
  'platform_cutover.inbox',
  'platform_cutover.ai-usage',
  'platform_cutover.analytics',
  'platform_cutover.payments',
  'platform_cutover.ops',
  'platform_cutover.audit',
];
const RATE = 12.5; // percent: 3333 piasters x 12.5% = 416.625, so the rounding is part of the assertion
const PRICE = 3333;

let ip = 0;
const freshIp = () => `10.93.${(ip >> 8) & 255}.${ip++ & 255}`;
const stub = (storeId: string) => e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
const unwrap = <T>(a: DoAnswer): T => {
  if (!a.ok) throw new Error(`DO refused: ${a.code} ${a.message ?? ''}`);
  return JSON.parse(a.json) as T;
};
async function doRead<T>(storeId: string, model: string, args: Record<string, unknown>) {
  return unwrap<T[]>(await stub(storeId).query(storeId, [{ model, op: 'findMany', args }]))[0];
}
async function doWrite(storeId: string, model: string, op: string, args: unknown) {
  const r = await stub(storeId).mutate(storeId, { ops: [{ model, op, args }] });
  expect(r.ok, JSON.stringify(r)).toBe(true);
}
const api = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  e.API.fetch(`${BASE}${path}`, {
    ...init,
    redirect: 'manual',
    headers: {
      'cf-connecting-ip': freshIp(),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });
async function until<T>(fn: () => Promise<T | null | undefined>, ms = 20_000): Promise<T | null> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v || Date.now() - t0 > ms) return v ?? null;
    await new Promise(r => setTimeout(r, 200));
  }
}

type Shop = {
  storeId: string;
  productId: string;
  merchant: Record<string, string>;
  affiliateId: string;
  code: string;
};
type Referral = {
  id: string;
  affiliateId: string;
  referralCode: string;
  status: string;
  orderId: string | null;
  commissionAmount: number | null;
};
type Aff = { id: string; totalEarned: number; pendingBalance: number; status: string };

describe.skipIf(e.E2E_DB === '1')(
  'affiliate credit on Durable Object stores (consented ref)',
  () => {
    let A: Shop;
    let B: Shop;
    let nSession = 0;
    let nPhone = 0;

    async function makeShop(slug: string, owner: string, code: string): Promise<Shop> {
      const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
        method: 'POST',
        body: JSON.stringify({ ownerId: owner, name: slug, slug, operator: true }),
      });
      expect(created.status).toBe(200);
      const storeId = ((await created.json()) as { id: string }).id;
      await e.PLATFORM_DB.prepare(
        "UPDATE store_subscriptions SET plan_code = 'pro', status = 'active' WHERE store_id = ?1"
      )
        .bind(storeId)
        .run();
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, ?4)'
      )
        .bind(`${slug}-aff-feature`, storeId, 'affiliate', Date.now())
        .run();
      await authState(`user:tv:${owner}`, [['set', `user:tv:${owner}`, '0', {}]]);
      const sa = await accessToken({
        userId: owner,
        jti: `j-${slug}`,
        role: 'store_admin',
        storeId,
      });
      const merchant = { authorization: `Bearer ${sa}`, 'x-store-id': storeId };
      await doWrite(storeId, 'PaymentConfig', 'create', {
        data: {
          id: crypto.randomUUID(),
          storeId,
          provider: 'cod',
          isEnabled: true,
          isDefault: true,
          testMode: true,
          displayName: 'cod',
        },
      });
      const productId = crypto.randomUUID();
      const now = Date.now();
      const seeded = await e.API.fetch(`${BASE}/internal/store-do/${storeId}/seed`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer workers-test-seed-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          products: [
            {
              id: productId,
              storeId,
              name: 'Lamp',
              nameAr: 'أباجورة',
              slug: `${slug}-lamp`,
              sku: `SKU-${slug}`,
              price: PRICE,
              costPrice: 1000,
              inventory: 500,
              status: 'active',
              createdAt: now,
              updatedAt: now,
            },
          ],
        }),
      });
      expect(seeded.status, await seeded.clone().text()).toBe(200);
      // the merchant invites an affiliate (approved, own rate); the test then pins its code so two stores can share one string
      const made = await api(`/stores/${storeId}/affiliates`, {
        method: 'POST',
        headers: merchant,
        body: JSON.stringify({
          name: `Aff ${slug}`,
          email: `aff-${slug}@example.test`,
          commissionRate: RATE,
        }),
      });
      expect(made.status, await made.clone().text()).toBe(201);
      const j = (await made.json()) as { data: { id?: string; affiliate?: { id: string } } };
      const affiliateId = (j.data.id ?? j.data.affiliate?.id)!;
      await doWrite(storeId, 'Affiliate', 'update', {
        where: { id: affiliateId, storeId },
        data: { referralCode: code },
      });
      return { storeId, productId, merchant, affiliateId, code };
    }

    /** The shopper pressed Accept and arrived through the link: the storefront's click report (GET .../affiliates/track). */
    async function click(
      shop: Shop,
      ref = shop.code,
      // by default the visitor of the next `place`
      session = `sess-aff-${nSession + 1}`
    ) {
      const r = await api(
        `/public/${shop.storeId}/affiliates/track?ref=${encodeURIComponent(ref)}`,
        { headers: { 'x-session-id': session } }
      );
      return r.status;
    }

    /** A real storefront checkout. `affiliateRef` undefined = the shopper did not accept cookies, so none is sent. */
    async function place(
      shop: Shop,
      opts: {
        affiliateRef?: unknown;
        idempotencyKey?: string;
        session?: string;
        phone?: string;
      } = {}
    ) {
      const sess = opts.session ?? `sess-aff-${++nSession}`;
      const h: Record<string, string> = { 'x-store-id': shop.storeId, 'x-session-id': sess };
      const add = await api('/public/cart/items', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ productId: shop.productId, quantity: 1 }),
      });
      expect(add.status, await add.clone().text()).toBeLessThan(300);
      const res = await api('/public/orders', {
        method: 'POST',
        headers: {
          ...h,
          ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          paymentMethod: 'cod',
          shippingAddress: {
            firstName: 'Aff',
            lastName: 'Buyer',
            address1: '1 Test St',
            city: 'Cairo',
            country: 'EG',
            phone: opts.phone ?? `+2010${String(7_000_000 + ++nPhone).padStart(8, '0')}`,
          },
          ...(opts.affiliateRef === undefined ? {} : { affiliateRef: opts.affiliateRef }),
        }),
      });
      const text = await res.text();
      let orderId = '';
      try {
        const j = JSON.parse(text) as { data?: { id?: string; order?: { id: string } } };
        orderId = j.data?.order?.id ?? j.data?.id ?? '';
      } catch {
        /* a non-JSON body: the status assertion reports it */
      }
      return { status: res.status, text, orderId };
    }

    const referrals = (shop: Shop) =>
      doRead<Referral>(shop.storeId, 'AffiliateReferral', { where: { storeId: shop.storeId } });
    const affiliate = async (shop: Shop) =>
      (await doRead<Aff>(shop.storeId, 'Affiliate', { where: { id: shop.affiliateId } }))[0]!;
    const orderTotal = async (shop: Shop, orderId: string) =>
      (
        await doRead<{ total: number }>(shop.storeId, 'Order', {
          where: { id: orderId, storeId: shop.storeId },
        })
      )[0]!.total;
    async function deliver(shop: Shop, orderId: string) {
      for (const to of ['confirmed', 'shipped', 'delivered']) {
        const r = await api(`/stores/${shop.storeId}/orders/${orderId}/status`, {
          method: 'PUT',
          headers: shop.merchant,
          body: JSON.stringify({ status: to }),
        });
        expect(r.status, `${to}: ${(await r.text()).slice(0, 200)}`).toBeLessThan(300);
      }
    }
    const clickedOf = async (shop: Shop) =>
      (await referrals(shop)).filter(r => r.status === 'clicked');
    /** Drop the clicked referrals left by earlier cases so each case starts from exactly the rows it creates. */
    async function clearClicked(shop: Shop) {
      for (const r of await clickedOf(shop))
        await doWrite(shop.storeId, 'AffiliateReferral', 'delete', {
          where: { id: r.id, storeId: shop.storeId },
        });
    }

    it('fixture: two DO stores, each with an approved affiliate, COD and one product', async () => {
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
      for (const [i, k] of MARKER_KEYS.entries())
        await e.PLATFORM_DB.prepare(
          'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
        )
          .bind(`aff-credit-marker-${i}`, k)
          .run();
      // the SAME code string in both stores: only the store the order is placed in may move
      A = await makeShop('aff-shop-a', 'owner-aff-a', 'SHARED10');
      B = await makeShop('aff-shop-b', 'owner-aff-b', 'SHARED10');
    }, 180_000);

    it('Accept: the order carries the code, the referral moves clicked -> converted, delivery pays the server-computed commission once', async () => {
      expect(await click(A)).toBe(200);
      const placed = await place(A, { affiliateRef: A.code });
      expect(placed.status, placed.text).toBeLessThan(300);
      const refs = await referrals(A);
      expect(refs).toHaveLength(1);
      expect(refs[0]).toMatchObject({
        affiliateId: A.affiliateId,
        status: 'converted',
        orderId: placed.orderId,
      });
      // nothing is paid before delivery (the existing design: commission is due at `delivered`)
      expect((await affiliate(A)).totalEarned).toBe(0);

      const total = await orderTotal(A, placed.orderId);
      const expected = Math.round((total * RATE) / 100);
      expect(Number.isInteger(expected) && expected > 0, `server total ${total}`).toBe(true);
      await deliver(A, placed.orderId);
      const paid = await until(async () => {
        const r = (await referrals(A))[0];
        return r?.status === 'commission_paid' ? r : null;
      });
      expect(paid, 'commission recorded on delivery').not.toBeNull();
      // integer piasters from the server's own order total and the affiliate's own rate, snapshotted on the referral
      expect(paid!.commissionAmount).toBe(expected);
      const aff = await affiliate(A);
      expect([aff.totalEarned, aff.pendingBalance]).toEqual([expected, expected]);
      // a second "delivered" (double click, courier webhook) credits nothing more
      await deliver(A, placed.orderId).catch(() => undefined);
      await new Promise(r => setTimeout(r, 1500));
      expect((await affiliate(A)).totalEarned).toBe(expected);
      // the other store, with the SAME code string, never moved
      expect((await affiliate(B)).totalEarned).toBe(0);
      expect(await referrals(B)).toEqual([]);
    }, 120_000);

    it('Reject / no answer: no code is sent, the order is placed, the clicked referral stays clicked, nobody is credited', async () => {
      await clearClicked(A);
      expect(await click(A)).toBe(200);
      const before = (await affiliate(A)).totalEarned;
      const placed = await place(A); // the storefront sends nothing without consent
      expect(placed.status, placed.text).toBeLessThan(300);
      expect(await clickedOf(A)).toHaveLength(1);
      await deliver(A, placed.orderId);
      await new Promise(r => setTimeout(r, 1500));
      expect((await affiliate(A)).totalEarned).toBe(before);
      expect(await clickedOf(A)).toHaveLength(1);
    }, 120_000);

    it('a made-up code or a malformed one never fails the checkout and credits nobody', async () => {
      await clearClicked(A);
      expect(await click(A)).toBe(200);
      for (const bad of [
        'NO-SUCH-CODE',
        'x'.repeat(500),
        12345,
        { $ne: 1 },
        ['SHARED10'],
        '  ',
        '',
      ]) {
        const placed = await place(A, { affiliateRef: bad });
        expect(placed.status, `${JSON.stringify(bad).slice(0, 40)}: ${placed.text}`).toBeLessThan(
          300
        );
      }
      expect(await clickedOf(A)).toHaveLength(1);
      expect((await clickedOf(A))[0]!.orderId).toBeNull();
    }, 120_000);

    it("a code that exists only in ANOTHER store is ignored: the order is placed, the other store's referral is untouched", async () => {
      await clearClicked(A);
      const onlyC = await makeShop('aff-shop-c', 'owner-aff-c', 'ONLY-IN-C');
      expect(await click(onlyC)).toBe(200);
      // a store-A shopper (or a tampered client) sends store C's code: the order is placed in A, store C's referral stays clicked
      const placed = await place(A, { affiliateRef: 'ONLY-IN-C' });
      expect(placed.status, placed.text).toBeLessThan(300);
      expect((await clickedOf(onlyC))[0]).toMatchObject({ status: 'clicked', orderId: null });
      expect(await clickedOf(A)).toEqual([]);
      expect((await affiliate(onlyC)).totalEarned).toBe(0);
    }, 180_000);

    it('the same code string in two stores: an order in B links B only, A stays clicked', async () => {
      await clearClicked(A);
      await clearClicked(B);
      expect(await click(A)).toBe(200);
      expect(await click(B)).toBe(200);
      const placed = await place(B, { affiliateRef: 'SHARED10' });
      expect(placed.status, placed.text).toBeLessThan(300);
      const bRef = (await referrals(B)).find(r => r.status === 'converted');
      expect(bRef).toMatchObject({ affiliateId: B.affiliateId, orderId: placed.orderId });
      expect(await clickedOf(A)).toHaveLength(1);
      expect((await clickedOf(A))[0]!.orderId).toBeNull();
    }, 120_000);

    it('a suspended affiliate is not linked at order time (the order is still placed)', async () => {
      await clearClicked(A);
      expect(await click(A)).toBe(200);
      await doWrite(A.storeId, 'Affiliate', 'update', {
        where: { id: A.affiliateId, storeId: A.storeId },
        data: { status: 'suspended' },
      });
      const placed = await place(A, { affiliateRef: A.code });
      expect(placed.status, placed.text).toBeLessThan(300);
      expect((await clickedOf(A))[0]).toMatchObject({ status: 'clicked', orderId: null });
      await doWrite(A.storeId, 'Affiliate', 'update', {
        where: { id: A.affiliateId, storeId: A.storeId },
        data: { status: 'approved' },
      });
    }, 120_000);

    it('a duplicate submit (same Idempotency-Key) and a concurrent pair link one referral to one order', async () => {
      await clearClicked(A);
      const sess = `sess-aff-dup-${++nSession}`;
      expect(await click(A, A.code, sess)).toBe(200);
      // the same details both times: with another phone it would be a changed request, which is refused (Ruling P07-1 b)
      const same = {
        affiliateRef: A.code,
        idempotencyKey: crypto.randomUUID(),
        session: sess,
        phone: '+201007999999',
      };
      const first = await place(A, same);
      expect(first.status, first.text).toBeLessThan(300);
      const retry = await place(A, same);
      expect(retry.status, retry.text).toBeLessThan(300);
      expect(retry.orderId).toBe(first.orderId);
      const linked = (await referrals(A)).filter(r => r.orderId === first.orderId);
      expect(linked).toHaveLength(1);
      expect(linked[0]!.status).toBe('converted');

      // two different shoppers at once, one of them clicked: exactly one order gets the referral
      await clearClicked(A);
      expect(await click(A)).toBe(200);
      const pair = await Promise.all([
        place(A, { affiliateRef: A.code }),
        place(A, { affiliateRef: A.code }),
      ]);
      for (const p of pair) expect(p.status, p.text).toBeLessThan(300);
      const mine = (await referrals(A)).filter(r =>
        pair.some(p => p.orderId && r.orderId === p.orderId)
      );
      expect(mine).toHaveLength(1);
    }, 180_000);
  }
);
