/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant, type Res } from './merchant-fixture';
import { doRead } from './do-read';

// M11 (register row 1083): merchant price tiers, group pricing and product moq / audience (B2B Task 4), ported from
// tests/integration/b2b-price-tier-api.test.ts (Postgres) onto the Worker + StoreDO + D1: every validation code, cross-store
// ownership, the plan gate (writes need b2b.wholesale, clearing never does) and stale-tier flagging, all over HTTP.
// Cache invalidation: the Postgres test spied on `invalidateB2bPricing`. Here a tier create / update / delete must be visible in the
// cached PUBLIC product payload, which is what the spy stood for. The group writes keep only the static guard
// (tests/unit/b2b-invalidate-callsites.test.ts): no cached public payload carries a group price, so HTTP cannot show it.
// The Postgres CHECK on the group discount is a Postgres mechanism: the same range (0..9000 bps) is refused at the edge, below.
const e = env as unknown as {
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
};
const feature = (storeId: string, on: boolean) =>
  e.PLATFORM_DB.prepare(
    'INSERT OR REPLACE INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, ?4, ?5)'
  )
    .bind(`ptapi-${storeId}`, storeId, 'b2b.wholesale', on ? 1 : 0, Date.now())
    .run();

let s: Merchant;
let o: Merchant;
const id: Record<string, string> = {};

const tiers = (p: string) => `/stores/${s.storeId}/products/${p}/price-tiers`;
const createTier = (p: string, body: Record<string, unknown>) =>
  call(tiers(p), { method: 'POST', token: s.token, body });
const listTiers = (p: string) => call(tiers(p), { token: s.token });
const errCode = (r: Res) => r.json?.error?.code as string | undefined;
const product = async (m: Merchant, name: string, price: number) => {
  const r = await call(`/stores/${m.storeId}/products`, {
    method: 'POST',
    token: m.token,
    body: { name, price, status: 'active', inventory: 100 },
  });
  const p = r.json?.data?.product ?? r.json?.data;
  if (!p?.id) throw new Error(`product create ${r.status} ${r.text.slice(0, 200)}`);
  return p.id as string;
};
const wipe = async (p: string) => {
  for (const t of (await listTiers(p)).json?.data?.tiers ?? [])
    await call(`${tiers(p)}/${t.id}`, { method: 'DELETE', token: s.token });
};
/** A variant through the merchant's own routes: stock has one writer in the StoreDO, so a generic `ProductVariant` create is refused. */
const variant = async (m: Merchant, productId: string, title: string, price?: number) => {
  const base = `/stores/${m.storeId}/products/${productId}`;
  const opt = await call(`${base}/options`, {
    method: 'POST',
    token: m.token,
    body: { name: 'Size', values: [{ value: title }] },
  });
  expect(opt.status, opt.text).toBe(201);
  const r = await call(`${base}/variants`, {
    method: 'POST',
    token: m.token,
    body: {
      ...(price ? { price } : {}),
      inventory: 5,
      optionValueIds: [opt.json.data.option.values[0].id],
    },
  });
  expect(r.status, r.text).toBe(201);
  return r.json.data.variant.id as string;
};
/** The tier prices a shopper is shown (the cached public payload every tier write must invalidate). */
const publicTierPrices = async (p: string) =>
  (
    await call(`/public/products/${p}`, { headers: { 'x-store-id': s.storeId } })
  ).json.data.product.priceTiers.map((t: { priceMinor: number }) => t.priceMinor);
const group = async (m: Merchant, name: string, extra: Record<string, unknown> = {}) => {
  const r = await call(`/stores/${m.storeId}/customer-groups`, {
    method: 'POST',
    token: m.token,
    body: { name, ...extra },
  });
  return r;
};

describe('B2B Task 4 on the Worker: tiers, group pricing, product moq / audience', () => {
  beforeAll(async () => {
    s = await bootstrapMerchant('ptapi-s', {
      afterCreate: sid => feature(sid, true).then(() => {}),
    });
    o = await bootstrapMerchant('ptapi-o');
    id.p = await product(s, 'P', 10_000);
    id.p2 = await product(s, 'P2', 3_000);
    id.op = await product(o, 'OP', 5_000);
    id.v = await variant(s, id.p, 'XL', 12_000);
    id.v2 = await variant(s, id.p2, 'other-product-variant');
    id.ov = await variant(o, id.op, 'OV');
    id.g = (await group(s, 'Wholesale')).json?.data?.group?.id;
    id.og = (await group(o, 'Wholesale')).json?.data?.group?.id;
    expect(id.g && id.og).toBeTruthy();
  }, 180_000);

  it('create / list / update / delete lifecycle, each write reaches the cached public payload', async () => {
    expect(await publicTierPrices(id.p)).toEqual([]); // fills the cache: a write that did not invalidate would keep this answer
    const c = await createTier(id.p, { minQty: 10, priceMinor: 9_000 });
    expect(c.status, c.text).toBe(201);
    expect(c.json.data.tier).toMatchObject({
      minQty: 10,
      priceMinor: 9_000,
      variantId: null,
      groupId: null,
    });
    // the invalidation runs after the response (deferAfterTenantCommit), so poll briefly; the cache itself lives far longer
    await expect.poll(() => publicTierPrices(id.p), { timeout: 5_000 }).toEqual([9_000]);
    const u = await call(`${tiers(id.p)}/${c.json.data.tier.id}`, {
      method: 'PUT',
      token: s.token,
      body: { priceMinor: 8_500 },
    });
    expect(u.status, u.text).toBe(200);
    expect(u.json.data.tier.priceMinor).toBe(8_500);
    await expect.poll(() => publicTierPrices(id.p), { timeout: 5_000 }).toEqual([8_500]);
    expect(
      (await listTiers(id.p)).json.data.tiers.map((t: { priceMinor: number }) => t.priceMinor)
    ).toEqual([8_500]);
    const d = await call(`${tiers(id.p)}/${c.json.data.tier.id}`, {
      method: 'DELETE',
      token: s.token,
    });
    expect(d.status, d.text).toBe(200);
    expect((await listTiers(id.p)).json.data.tiers).toEqual([]);
    await expect.poll(() => publicTierPrices(id.p), { timeout: 5_000 }).toEqual([]);
  });

  it('refuses with the right code and writes nothing: ABOVE_BASE, NOT_MONOTONE, DUPLICATE, VARIANT_ABOVE_PRODUCT, LIMIT', async () => {
    expect((await createTier(id.p, { minQty: 10, priceMinor: 9_000 })).status).toBe(201);
    const code = async (body: Record<string, unknown>) => errCode(await createTier(id.p, body));
    expect(await code({ minQty: 20, priceMinor: 10_000 })).toBe('TIER_ABOVE_BASE');
    expect(await code({ minQty: 20, priceMinor: 9_500 })).toBe('TIER_NOT_MONOTONE');
    expect(await code({ minQty: 10, priceMinor: 8_000 })).toBe('TIER_DUPLICATE');
    // product tier 10+ = 9000; a variant tier priced above it is refused, equal is fine
    expect(await code({ variantId: id.v, minQty: 10, priceMinor: 11_000 })).toBe(
      'TIER_VARIANT_ABOVE_PRODUCT'
    );
    expect(
      (await createTier(id.p, { variantId: id.v, minQty: 10, priceMinor: 9_000 })).status
    ).toBe(201);
    // limit: 10 per scope; the group scope takes 10 and the 11th is refused
    for (let k = 0; k < 10; k++)
      expect(
        (await createTier(id.p, { groupId: id.g, minQty: 2 + k, priceMinor: 9_000 - k * 100 }))
          .status
      ).toBe(201);
    expect(await code({ groupId: id.g, minQty: 50, priceMinor: 1_000 })).toBe('TIER_LIMIT');
    expect((await listTiers(id.p)).json.data.tiers).toHaveLength(12);
    await wipe(id.p);
    expect((await listTiers(id.p)).json.data.tiers).toEqual([]);
  });

  it("ownership: another store's product / variant / group, and another product's variant, are 404 and write nothing", async () => {
    const r = (b: Record<string, unknown>, p = id.p) => createTier(p, b);
    expect((await r({ minQty: 5, priceMinor: 100 }, id.op)).status).toBe(404);
    expect((await r({ variantId: id.ov, minQty: 5, priceMinor: 100 })).status).toBe(404);
    expect((await r({ variantId: id.v2, minQty: 5, priceMinor: 100 })).status).toBe(404);
    expect((await r({ groupId: id.og, minQty: 5, priceMinor: 100 })).status).toBe(404);
    const foreign = await call(`/stores/${o.storeId}/products/${id.p}/price-tiers`, {
      token: s.token,
    });
    expect([403, 404]).toContain(foreign.status);
    expect(await doRead(s.storeId, 'ProductPriceTier', { where: { productId: id.p } })).toEqual([]);
  });

  it('warns below cost, and flags a tier STALE (not clamped) when the base is later lowered under it', async () => {
    const put = (body: Record<string, unknown>) =>
      call(`/stores/${s.storeId}/products/${id.p}`, { method: 'PUT', token: s.token, body });
    expect((await put({ costPrice: 7_000 })).status).toBe(200);
    const low = await createTier(id.p, { minQty: 10, priceMinor: 6_500 });
    expect(low.status, low.text).toBe(201);
    expect(low.json.data.warnings.map((w: { code: string }) => w.code)).toEqual([
      'TIER_BELOW_COST',
    ]);
    expect((await put({ price: 6_000, costPrice: null })).status).toBe(200);
    expect((await listTiers(id.p)).json.data.tiers[0]).toMatchObject({
      priceMinor: 6_500,
      stale: true,
    });
    expect((await put({ price: 10_000 })).status).toBe(200);
    await wipe(id.p);
  });

  it('plan gate: with b2b.wholesale OFF, creating / updating a tier is 403 FEATURE_DISABLED, but deleting and listing still work', async () => {
    const t = await createTier(id.p, { minQty: 10, priceMinor: 9_000 });
    expect(t.status, t.text).toBe(201);
    const tierId = t.json.data.tier.id;
    await feature(s.storeId, false);
    try {
      const c = await createTier(id.p, { minQty: 20, priceMinor: 8_000 });
      expect([c.status, errCode(c)]).toEqual([403, 'FEATURE_DISABLED']);
      const u = await call(`${tiers(id.p)}/${tierId}`, {
        method: 'PUT',
        token: s.token,
        body: { priceMinor: 8_000 },
      });
      expect([u.status, errCode(u)]).toEqual([403, 'FEATURE_DISABLED']);
      expect((await listTiers(id.p)).json.data.tiers).toHaveLength(1);
      const d = await call(`${tiers(id.p)}/${tierId}`, { method: 'DELETE', token: s.token });
      expect(d.status, d.text).toBe(200);
    } finally {
      await feature(s.storeId, true);
    }
  });

  it('group pricing fields round-trip, the list reports tierCount, and deleting the group removes its tiers', async () => {
    const created = await group(s, 'Pricing', {
      pricingMode: 'percent_off',
      discountBps: 1_250,
      isWholesale: true,
      requiresApproval: true,
    });
    expect(created.status, created.text).toBe(201);
    const g = created.json.data.group;
    expect(g).toMatchObject({
      pricingMode: 'percent_off',
      discountBps: 1_250,
      isWholesale: true,
      requiresApproval: true,
    });
    expect((await createTier(id.p, { groupId: g.id, minQty: 5, priceMinor: 8_000 })).status).toBe(
      201
    );
    const listed = (
      await call(`/stores/${s.storeId}/customer-groups`, { token: s.token })
    ).json.data.groups.find((x: { id: string }) => x.id === g.id);
    expect(listed.tierCount).toBe(1);
    const up = await call(`/stores/${s.storeId}/customer-groups/${g.id}`, {
      method: 'PUT',
      token: s.token,
      body: { discountBps: 2_000 },
    });
    expect(up.status, up.text).toBe(200);
    expect(up.json.data.group.discountBps).toBe(2_000);
    const del = await call(`/stores/${s.storeId}/customer-groups/${g.id}`, {
      method: 'DELETE',
      token: s.token,
    });
    expect(del.status, del.text).toBe(200);
    expect(await doRead(s.storeId, 'ProductPriceTier', { where: { groupId: g.id } })).toEqual([]); // cascaded
    await wipe(id.p);
  });

  it('an out-of-range group discount is refused (0..9000 bps)', async () => {
    const r = await group(s, 'Bad', { discountBps: 9_001 });
    expect(r.status).toBe(400);
  });

  it('product moq / audience: setting them needs b2b.wholesale; clearing never does (B2B-1b)', async () => {
    const put = (p: string, body: Record<string, unknown>) =>
      call(`/stores/${s.storeId}/products/${p}`, { method: 'PUT', token: s.token, body });
    expect((await put(id.p2, { moq: 6, audience: 'wholesale_only' })).status).toBe(200);
    expect((await doRead(s.storeId, 'Product', { where: { id: id.p2 } }))[0]).toMatchObject({
      moq: 6,
      audience: 'wholesale_only',
    });
    await feature(s.storeId, false);
    try {
      expect(errCode(await put(id.p2, { moq: 8 }))).toBe('FEATURE_DISABLED');
      expect(errCode(await put(id.p, { audience: 'wholesale_only' }))).toBe('FEATURE_DISABLED');
      expect((await put(id.p2, { moq: null, audience: 'public' })).status).toBe(200); // clearing is always allowed
      expect((await doRead(s.storeId, 'Product', { where: { id: id.p2 } }))[0]).toMatchObject({
        moq: null,
        audience: 'public',
      });
    } finally {
      await feature(s.storeId, true);
    }
  });
});
