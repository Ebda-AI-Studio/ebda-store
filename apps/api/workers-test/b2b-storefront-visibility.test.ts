/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant, type Res } from './merchant-fixture';
import { doCreate, doRead } from './do-read';
import { accessToken, authState } from './helpers';

// M11 (register row 1083): B2B Task 6 storefront visibility, ported from tests/integration/b2b-storefront-visibility.test.ts
// (Postgres) onto the Worker + StoreDO + D1, over HTTP: wholesale-only products are invisible to every anonymous surface and to
// signed-in non-members (404, no existence oracle) and reachable only by approved members through no-store routes; the public
// payload carries the MOQ and PUBLIC tiers only; the buyer price endpoint is session-only, strict and private.
// The Postgres search definers are gone; what they promised is asserted here over HTTP (search, suggestions, filters, and hidden
// products never taking a slot before the limit). packages/repo/test/do-search.test.ts checks the same rule on the index itself.
const e = env as unknown as {
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  KV_CACHE: { delete(k: string): Promise<void> };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      authOp(s: string, op: string, a: string): Promise<{ ok: boolean }>;
    };
  };
};
/** The override row, then the cached feature map dropped, as every product write of a feature does (FeatureService.invalidateCache). */
const feature = async (storeId: string, on: boolean) => {
  await e.PLATFORM_DB.prepare(
    'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, ?4, ?5)'
  )
    .bind(`b2bsf-${storeId}`, storeId, 'b2b.wholesale', on ? 1 : 0, Date.now())
    .run();
  await e.KV_CACHE.delete(`cache:features:store:v3:${storeId}`);
};

let m: Merchant;
const id: Record<string, string> = {};
const tok: Record<string, string> = {};
let n = 0;
const TAG = `tea${Date.now().toString(36)}`; // one word shared by both names, so every search below matches both products

const admin = (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  call(`/stores/${m.storeId}${path}`, { method, token: m.token, body });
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
    const pubP = await product(`${TAG} public`, 10_000);
    const wsP = await product(`${TAG} wholesale`, 8_000);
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
    const member = await shopper('member');
    const plain = await shopper('plain');
    const dormant = await shopper('dormant');
    Object.assign(id, { member: member.userId, plain: plain.userId, dormant: dormant.userId });
    Object.assign(tok, { member: member.token, plain: plain.token, dormant: dormant.token });
    // the merchant's own route: `customers` has no generic writer in the StoreDO
    const assign = async (s: { userId: string }, groupId: string | null) => {
      const r = await admin(
        '/customers/group-assignment',
        { userId: s.userId, firstName: 'C', lastName: 'T', groupId },
        'PUT'
      );
      expect(r.status, r.text).toBe(200);
    };
    await assign(member, g);
    await assign(dormant, dormantGroup);
    await assign(plain, g); // makes the linked row ...
    await assign(plain, null); // ... that belongs to no group
    // closed only now: a shopper who was a member of a group the merchant has since switched off
    const closed = await admin(`/customer-groups/${dormantGroup}`, { isActive: false }, 'PUT');
    expect(closed.status, closed.text).toBe(200);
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

  it('RF9: search, suggestions and filters never contain a wholesale-only product', async () => {
    const ids = (r: Res) => (r.json.data.products as Array<{ id: string }>).map(p => p.id);
    const storefront = await pub(`/products?search=${TAG}&limit=50`);
    expect(storefront.status, storefront.text).toBe(200);
    expect(ids(storefront)).toEqual([id.pub]);
    const advanced = await admin(`/products/search?q=${TAG}`);
    expect(advanced.status, advanced.text).toBe(200);
    expect(ids(advanced)).toEqual([id.pub]);
    for (const r of [
      await admin(`/products/suggestions?q=${TAG}`),
      await pub(`/${m.storeId}/search/suggest?q=${TAG}`),
    ]) {
      expect(r.status, r.text).toBe(200);
      expect(r.text).toContain(id.pub); // a positive control: an empty answer would prove nothing
      expect(r.text).not.toContain(id.ws);
    }
    const filters = await admin('/products/filters');
    expect(filters.status, filters.text).toBe(200);
    expect(filters.json.data.filters.priceRange.min).toBeGreaterThan(8_000); // 8000 is the hidden product's price
  });

  it('search excludes wholesale-only BEFORE the limit (15 hidden among 12 public still returns 12 public)', async () => {
    const tag = `srch${Date.now().toString(36)}`;
    const make = async (i: number, name: string, audience: string) => {
      const pid = crypto.randomUUID();
      await doCreate(m.storeId, 'Product', {
        id: pid,
        storeId: m.storeId,
        name,
        slug: `${tag}-${audience === 'public' ? 'pub' : 'ws'}-${i}`,
        price: 20_000,
        status: 'active',
        audience,
      });
      return pid;
    };
    for (let i = 0; i < 12; i++) await make(i, `${tag} widget ${i}`, 'public');
    const hidden: string[] = [];
    // the shorter name ranks ABOVE the public rows, so only the visibility rule keeps them out of the 12 slots
    for (let i = 0; i < 15; i++) hidden.push(await make(i, `${tag} hidden`, 'wholesale_only'));
    const search = async (r: Promise<Res>) => {
      const res = await r;
      expect(res.status, res.text).toBe(200);
      return (res.json.data.products as Array<{ id: string }>).map(p => p.id);
    };
    const shown = await search(pub(`/products?search=${tag}&limit=12`));
    expect(shown).toHaveLength(12);
    expect(shown.filter(x => hidden.includes(x))).toEqual([]);
    expect(await search(pub(`/products?search=${tag}%20hidden&limit=12`))).toEqual([]);
    const merchant = await search(admin(`/products?search=${tag}&limit=50`));
    expect(hidden.filter(h => !merchant.includes(h))).toEqual([]); // the merchant still finds every one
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
    // The Worker under test caches (NODE_ENV is not `test`): the slug and the id are two cache keys of one payload, so the read
    // with the plan off is a fresh one. That a tier write drops the cached payload is asserted in price-tier-api.test.ts.
    const read = async (key: string) => (await pub(`/products/${key}`)).json.data.product;
    const p = await read(id.pubSlug);
    expect(p.moq).toBe(3);
    expect(p.priceTiers).toEqual([{ variantId: null, minQty: 10, priceMinor: 9_000 }]); // 7000 is the group's; 12000 is stale
    await feature(m.storeId, false);
    try {
      const off = await read(id.pub);
      expect(off.id).toBe(p.id);
      expect(off.priceTiers).toEqual([]);
      expect(off.moq).toBe(3);
    } finally {
      await feature(m.storeId, true);
    }
  });

  it("final review minor 2: a VARIANT tier at or above that variant's own price is stale and not shown; one below it is", async () => {
    // its own product: a variant left on `id.pub` would change every later cart case
    const cup = await product('Sized cup', 10_000);
    const option = await admin(`/products/${cup.id}/options`, {
      name: 'Size',
      values: [{ value: 'Big' }],
    });
    expect(option.status, option.text).toBe(201);
    const made = await admin(`/products/${cup.id}/variants`, {
      price: 9_500,
      inventory: 5,
      optionValueIds: [option.json.data.option.values[0].id],
    });
    expect(made.status, made.text).toBe(201);
    const variantId = made.json.data.variant.id as string;
    for (const t of [
      { minQty: 10, priceMinor: 9_000 },
      { variantId, minQty: 5, priceMinor: 9_600 }, // above the variant's 9500: never applied
      { variantId, minQty: 20, priceMinor: 9_400 }, // a real break for this variant
    ])
      await doCreate(m.storeId, 'ProductPriceTier', {
        storeId: m.storeId,
        productId: cup.id,
        ...t,
      });
    const p = (await pub(`/products/${cup.slug}`)).json.data.product;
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
    // 200, not 201: this is the storefront route (public.routes.ts POST /cart/items answers `res.json`);
    // only the merchant route (/stores/:id/cart/items) answers 201. The Postgres original called
    // CartService.addItem directly and asserted no status at all, so 201 was never part of this case.
    expect(ok.status, ok.text).toBe(200);
    const items = ok.json.data.cart.items as Array<{ productId: string; unitPrice: number }>;
    expect(items.map(i => i.productId)).toEqual([id.ws]);
    expect(items[0]!.unitPrice).toBe(7_200); // 10% off 8000
    // the bulk add (cart sync after sign-in) skips it for a guest, exactly like an unknown product
    const bulk = await call('/public/cart/sync', {
      method: 'POST',
      headers: H({ 'x-session-id': `sf-b-${Date.now()}` }),
      body: { items: [{ productId: id.ws, quantity: 1 }] },
    });
    expect(bulk.status, bulk.text).toBe(200);
    expect(bulk.json.data.cart.items).toEqual([]);
  });

  it('the cart line reports the highest price break on offer so the stepper can reach it (anonymous: the public break only)', async () => {
    const r = await call('/public/cart/items', {
      method: 'POST',
      headers: H({ 'x-session-id': `sf-ladder-${Date.now()}` }),
      body: { productId: id.pub, quantity: 1 },
    });
    expect(r.status, r.text).toBe(200); // the storefront route answers 200; see the cart-add case above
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
    const placed = (ok.json.data.order ?? ok.json.data) as { id: string };
    const lines = await doRead(m.storeId, 'OrderItem', { where: { orderId: placed.id } });
    expect(lines.map(l => l.productId)).toEqual([id.ws]);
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
      expect(ids).not.toContain(id.pub);
      const rows = await doRead(m.storeId, 'Product', { where: { id: { in: ids } } });
      expect([...new Set(rows.map(r => r.audience))]).toEqual(['wholesale_only']); // nothing else is listed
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
