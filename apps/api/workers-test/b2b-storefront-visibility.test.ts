/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant, type Res } from './merchant-fixture';
import { doCreate } from './do-read';
import { accessToken, authState } from './helpers';

// M11 (register row 1083): B2B Task 6 storefront visibility, ported from tests/integration/b2b-storefront-visibility.test.ts
// (Postgres) onto the Worker + StoreDO + D1, over HTTP: wholesale-only products are invisible to every anonymous surface and to
// signed-in non-members (404, no existence oracle) and reachable only by approved members through no-store routes; the public
// payload carries the MOQ and PUBLIC tiers only; the buyer price endpoint is session-only, strict and private.
// Not ported (Postgres-only mechanism): the raw-SQL search definers. The D1 search is covered by packages/repo/test/do-search.test.ts
// and tests/unit/b2b-raw-product-sql-visibility.test.ts, which keep wholesale-only products out before the limit.
const e = env as unknown as {
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      authOp(s: string, op: string, a: string): Promise<{ ok: boolean }>;
    };
  };
};
const feature = (storeId: string, on: boolean) =>
  e.PLATFORM_DB.prepare(
    'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, ?4, ?5)'
  )
    .bind(`b2bsf-${storeId}`, storeId, 'b2b.wholesale', on ? 1 : 0, Date.now())
    .run();

let m: Merchant;
const id: Record<string, string> = {};
const tok: Record<string, string> = {};
let n = 0;

const H = (extra: Record<string, string> = {}) => ({ 'x-store-id': m.storeId, ...extra });
const pub = (path: string, token?: string, extra: Record<string, string> = {}) =>
  call(`/public${path}`, { token, headers: H(extra) });
const product = async (name: string, price: number, extra: Record<string, unknown> = {}) => {
  const r = await call(`/stores/${m.storeId}/products`, {
    method: 'POST',
    token: m.token,
    body: { name, price, status: 'active', inventory: 100, ...extra },
  });
  expect(r.status, r.text).toBe(201);
  return (r.json.data.product ?? r.json.data) as { id: string; slug: string };
};
const setProduct = (pid: string, body: Record<string, unknown>) =>
  call(`/stores/${m.storeId}/products/${pid}`, { method: 'PUT', token: m.token, body });

/** A shopper account in the store's DO (the op /auth/register calls), verified, with a customer token. */
async function shopper(tag: string): Promise<{ userId: string; token: string; email: string }> {
  const userId = crypto.randomUUID();
  const email = `${tag}-${++n}@exit-test.invalid`;
  const hex = (crypto.randomUUID() + crypto.randomUUID()).split('-').join('');
  const vtoken = `${m.storeId}~${hex}`;
  const vhash = [
    ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(vtoken))),
  ]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  const ns = e.STORE_DO;
  const reg = await ns.get(ns.idFromName(m.storeId)).authOp(
    m.storeId,
    'register',
    JSON.stringify({
      id: userId,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: tag,
      lastName: 'T',
      verification: { tokenHash: vhash, expiresAt: Date.now() + 3_600_000, rowId: `v-${tag}-${n}` },
    })
  );
  expect(reg.ok, JSON.stringify(reg)).toBe(true);
  const verified = await call('/auth/verify-email', {
    method: 'POST',
    body: { token: vtoken },
  });
  expect(verified.status, verified.text).toBe(200);
  await authState(`user:tv:${userId}`, [['set', `user:tv:${userId}`, '0', {}]]);
  const token = await accessToken({
    userId,
    jti: `j-b2bsf-${tag}`,
    role: 'customer',
    storeId: m.storeId,
  });
  return { userId, token, email };
}
const code = (r: Res) => r.json?.error?.code as string | undefined;

describe('B2B Task 6 on the Worker: storefront visibility, public payload, buyer price endpoint', () => {
  beforeAll(async () => {
    m = await bootstrapMerchant('b2bsf', { afterCreate: sid => feature(sid, true).then(() => {}) });
    const pubP = await product(`Tea public ${Date.now()}`, 10_000);
    const wsP = await product(`Tea wholesale ${Date.now()}`, 8_000);
    id.pub = pubP.id;
    id.pubSlug = pubP.slug;
    id.ws = wsP.id;
    id.wsSlug = wsP.slug;
    expect((await setProduct(id.ws, { audience: 'wholesale_only' })).status).toBe(200);
    expect((await setProduct(id.pub, { moq: 3 })).status).toBe(200);
    const mkGroup = async (body: Record<string, unknown>) => {
      const r = await call(`/stores/${m.storeId}/customer-groups`, {
        method: 'POST',
        token: m.token,
        body,
      });
      expect(r.status, r.text).toBe(201);
      return r.json.data.group.id as string;
    };
    const g = await mkGroup({
      name: 'Wholesale',
      isWholesale: true,
      pricingMode: 'percent_off',
      discountBps: 1_000,
    });
    const dormantGroup = await mkGroup({ name: 'Dormant', isWholesale: true });
    expect(
      (
        await call(`/stores/${m.storeId}/customer-groups/${dormantGroup}`, {
          method: 'PUT',
          token: m.token,
          body: { isActive: false },
        })
      ).status
    ).toBe(200);
    const member = await shopper('member');
    const plain = await shopper('plain');
    const dormant = await shopper('dormant');
    Object.assign(id, { member: member.userId, plain: plain.userId, dormant: dormant.userId });
    Object.assign(tok, { member: member.token, plain: plain.token, dormant: dormant.token });
    for (const [s, groupId] of [
      [member, g],
      [dormant, dormantGroup],
      [plain, null],
    ] as const)
      await doCreate(m.storeId, 'Customer', {
        storeId: m.storeId,
        email: s.email,
        firstName: 'C',
        lastName: 'T',
        userId: s.userId,
        ...(groupId ? { groupId } : {}),
      });
    // tiers seeded straight into the DO: the 12000 stale tier (above the 10000 base) cannot be created through the API
    for (const t of [
      { minQty: 10, priceMinor: 9_000 },
      { minQty: 10, priceMinor: 7_000, groupId: g },
      { minQty: 50, priceMinor: 12_000 },
    ])
      await doCreate(m.storeId, 'ProductPriceTier', {
        storeId: m.storeId,
        productId: id.pub,
        ...t,
      });
  }, 240_000);

  it('RF9: the anonymous public listing and detail never contain a wholesale-only product', async () => {
    const list = await pub('/products?limit=50');
    expect(list.status, list.text).toBe(200);
    const ids = (list.json.data.products as Array<{ id: string }>).map(p => p.id);
    expect(ids).toContain(id.pub);
    expect(ids).not.toContain(id.ws);
    expect((await pub(`/products/${id.wsSlug}`)).status).toBe(404);
    expect((await pub(`/products/${id.ws}`)).status).toBe(404);
    expect((await pub(`/products/${id.pubSlug}`)).status).toBe(200);
  });

  it('a signed-in non-member and a dormant-group member get the same 404 as an unknown product', async () => {
    const unknown = await pub(`/products/${crypto.randomUUID()}`);
    for (const t of [undefined, tok.plain, tok.dormant]) {
      const r = await pub(`/products/${id.ws}`, t);
      expect(r.status).toBe(unknown.status);
      expect(code(r)).toBe(code(unknown));
    }
  });

  it('the public product payload carries the MOQ and PUBLIC tiers only: no group tier, no stale tier; tiers vanish with the plan, the MOQ stays (B2B-1b)', async () => {
    const read = async () => (await pub(`/products/${id.pubSlug}`)).json.data.product;
    const p = await read();
    expect(p.moq).toBe(3);
    expect(p.priceTiers).toEqual([{ variantId: null, minQty: 10, priceMinor: 9_000 }]); // 7000 is the group's; 12000 is stale
    await feature(m.storeId, false);
    try {
      const off = await read();
      expect(off.priceTiers).toEqual([]);
      expect(off.moq).toBe(3);
    } finally {
      await feature(m.storeId, true);
    }
  });

  it("final review minor 2: a VARIANT tier at or above that variant's own price is stale and not shown; one below it is", async () => {
    const variantId = crypto.randomUUID();
    await doCreate(m.storeId, 'ProductVariant', {
      id: variantId,
      productId: id.pub,
      title: 'Big',
      price: 9_500,
      inventory: 5,
      isActive: true,
    });
    for (const t of [
      { variantId, minQty: 5, priceMinor: 9_600 }, // above the variant's 9500: never applied
      { variantId, minQty: 20, priceMinor: 9_400 }, // a real break for this variant
    ])
      await doCreate(m.storeId, 'ProductPriceTier', {
        storeId: m.storeId,
        productId: id.pub,
        ...t,
      });
    const p = (await pub(`/products/${id.pubSlug}`)).json.data.product;
    expect(p.priceTiers).toHaveLength(2);
    expect(p.priceTiers).toEqual(
      expect.arrayContaining([
        { variantId: null, minQty: 10, priceMinor: 9_000 },
        { variantId, minQty: 20, priceMinor: 9_400 },
      ])
    );
  });

  it('cart add: a wholesale-only product is a plain 404 for guests and non-members, allowed for an active-group member at the group price', async () => {
    const add = (sessionId: string, productId: string, token?: string) =>
      call('/public/cart/items', {
        method: 'POST',
        token,
        headers: H({ 'x-session-id': sessionId }),
        body: { productId, quantity: 1 },
      });
    const unknown = await add(`sf-unk-${Date.now()}`, crypto.randomUUID());
    for (const t of [undefined, tok.plain, tok.dormant]) {
      const r = await add(`sf-a-${++n}-${Date.now()}`, id.ws, t);
      expect([r.status, code(r)]).toEqual([404, 'NOT_FOUND']);
      expect(r.json.error.message).toBe(unknown.json.error.message); // no existence oracle
    }
    const ok = await add(`sf-m-${Date.now()}`, id.ws, tok.member);
    expect(ok.status, ok.text).toBe(201);
    const items = ok.json.data.cart.items as Array<{ productId: string; unitPrice: number }>;
    expect(items.map(i => i.productId)).toEqual([id.ws]);
    expect(items[0]!.unitPrice).toBe(7_200); // 10% off 8000
  });

  it('the cart line reports the highest price break on offer so the stepper can reach it (anonymous: the public break only)', async () => {
    const r = await call('/public/cart/items', {
      method: 'POST',
      headers: H({ 'x-session-id': `sf-ladder-${Date.now()}` }),
      body: { productId: id.pub, quantity: 1 },
    });
    expect(r.status, r.text).toBe(201);
    const line = r.json.data.cart.items[0] as {
      priceSource: string;
      priceLadderTopMinQty: number | null;
    };
    expect(line.priceSource).toBe('base'); // 1 unit: no break reached yet ...
    expect(line.priceLadderTopMinQty).toBe(10); // ... but the 10+ break is on offer
  });

  it('checkout: a wholesale-only line left in the cart is refused 409 PRODUCT_NO_LONGER_AVAILABLE for a non-member, and ordered for the member', async () => {
    const sessionOf = () => `sf-co-${++n}-${Date.now()}`;
    const order = (sessionId: string, token: string) =>
      call('/public/orders', {
        method: 'POST',
        token,
        headers: H({ 'x-session-id': sessionId }),
        body: {
          paymentMethod: 'cod',
          shippingAddress: {
            firstName: 'Mona',
            lastName: 'Adel',
            address1: '1 Test St',
            city: 'Cairo',
            country: 'EG',
            phone: '+201012345601',
          },
        },
      });
    const s1 = sessionOf();
    await call('/public/cart/items', {
      method: 'POST',
      token: tok.member,
      headers: H({ 'x-session-id': s1 }),
      body: { productId: id.ws, quantity: 1 },
    });
    const ok = await order(s1, tok.member!);
    expect(ok.status, ok.text).toBeLessThan(300);
    const s2 = sessionOf();
    await call('/public/cart/items', {
      method: 'POST',
      token: tok.member,
      headers: H({ 'x-session-id': s2 }),
      body: { productId: id.ws, quantity: 1 },
    });
    const refused = await order(s2, tok.plain!); // the cart was built by the member; the buyer now is not one
    expect([refused.status, code(refused)]).toEqual([409, 'PRODUCT_NO_LONGER_AVAILABLE']);
    expect(refused.json.error.details?.productIds).toEqual([id.ws]);
  });

  describe('POST /public/pricing/resolve (private, session-only, strict)', () => {
    const post = (token: string | undefined, body: unknown) =>
      call('/public/pricing/resolve', { method: 'POST', token, headers: H(), body });
    it('is private / no-store, a guest gets retail + public tiers, a member gets the group price, and the body can carry no price', async () => {
      const items = [
        { productId: id.pub, qty: 1 },
        { productId: id.pub, qty: 10 },
      ];
      const guest = await post(undefined, { items });
      expect(guest.status, guest.text).toBe(200);
      expect(guest.headers.get('cache-control')).toContain('no-store');
      expect(guest.json.data.prices.map((p: { unitPrice: number }) => p.unitPrice)).toEqual([
        10_000, 9_000,
      ]);
      const member = await post(tok.member, { items });
      expect(
        member.json.data.prices.map((p: { unitPrice: number; priceSource: string }) => [
          p.unitPrice,
          p.priceSource,
        ])
      ).toEqual([
        [9_000, 'group'],
        [7_000, 'tier'],
      ]);
      expect(
        (await post(tok.member, { items: [{ productId: id.pub, qty: 1, price: 1 }] })).status
      ).toBe(400);
      expect((await post(tok.member, { items: [{ productId: id.pub, qty: 1.5 }] })).status).toBe(
        400
      );
      expect(
        (await post(tok.member, { items: [{ productId: id.pub, qty: 1 }], unitPrice: 1 })).status
      ).toBe(400);
      expect(
        (
          await post(tok.member, {
            items: Array.from({ length: 51 }, () => ({ productId: id.pub, qty: 1 })),
          })
        ).status
      ).toBe(400);
    });
    it('a wholesale-only product is priced for a member and simply ABSENT for everyone else (no oracle)', async () => {
      const body = { items: [{ productId: id.ws, qty: 1 }] };
      expect((await post(tok.member, body)).json.data.prices).toHaveLength(1);
      for (const t of [undefined, tok.plain, tok.dormant]) {
        const r = await post(t, body);
        expect(r.status).toBe(200);
        expect(r.json.data.prices).toEqual([]);
      }
    });
  });

  describe("the approved buyer's wholesale catalogue", () => {
    it('lists / shows wholesale-only products for an active-group member, no-store; a plain 404 for guests and non-members', async () => {
      const list = await pub('/wholesale/products', tok.member);
      expect(list.status, list.text).toBe(200);
      expect(list.headers.get('cache-control')).toContain('no-store');
      const ids = (list.json.data.products as Array<{ id: string }>).map(p => p.id);
      expect(ids).toContain(id.ws);
      expect(ids).not.toContain(id.pub); // only wholesale-only products
      const one = await pub(`/wholesale/products/${id.wsSlug}`, tok.member);
      expect(one.status, one.text).toBe(200);
      expect(one.json.data.product.id).toBe(id.ws);
      for (const t of [undefined, tok.plain, tok.dormant]) {
        expect((await pub('/wholesale/products', t)).status).toBe(404);
        expect((await pub(`/wholesale/products/${id.wsSlug}`, t)).status).toBe(404);
      }
      // a PUBLIC product is not served by the wholesale-only detail route
      expect((await pub(`/wholesale/products/${id.pubSlug}`, tok.member)).status).toBe(404);
    });
  });
});
