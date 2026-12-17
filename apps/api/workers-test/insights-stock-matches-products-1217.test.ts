/// <reference types="@cloudflare/vitest-pool-workers/types" />
// @runtime: workers
/**
 * PROOF-TESTS-1217 row 3168: the Insights product-velocity page prints the SAME stock as the Products list (the live fault was
 * «stock 1 on the velocity page, 21 in the list»). Built Worker + D1 + StoreDO over HTTP: a plain product, a variant product with
 * an active pair of variants and a DISABLED one (a disabled variant is not stock), and a product whose unused parent column drifted
 * negative; each is sold once (a real checkout, cash collected) so it ranks in the 30-day velocity, then both screens' numbers are
 * compared, and pinned to the numbers the rule gives.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { accessToken, authState } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      moneyOp(
        storeId: string,
        op: string,
        argsJson: string
      ): Promise<{ ok: true; json: string } | { ok: false; code: string }>;
    };
  };
};
const BASE = 'https://api.ebda.app/api/v1';

describe('insights velocity stock equals the Products list stock', () => {
  let shop: Merchant;
  let su = '';
  const ids = {
    plain: crypto.randomUUID(),
    variant: crypto.randomUUID(),
    drift: crypto.randomUUID(),
  };
  const variants = {
    a: crypto.randomUUID(),
    b: crypto.randomUUID(),
    off: crypto.randomUUID(),
    d1: crypto.randomUUID(),
    d2: crypto.randomUUID(),
  };
  let n = 0;

  /** A real checkout (cart line, order, cash-on-delivery payment) then the merchant marks the cash collected. */
  async function sell(productId: string, variantId?: string) {
    const session = `sess-stock-${++n}`;
    const h = { 'x-store-id': shop.storeId, 'x-session-id': session };
    const add = await call('/public/cart/items', {
      method: 'POST',
      headers: h,
      body: { productId, quantity: 1, ...(variantId ? { variantId } : {}) },
    });
    expect(add.status, add.text).toBeLessThan(300);
    const placed = await call('/public/orders', {
      method: 'POST',
      headers: h,
      body: {
        paymentMethod: 'cod',
        shippingAddress: {
          firstName: 'Stock',
          lastName: 'Buyer',
          address1: '1 Test St',
          city: 'Cairo',
          phone: `+2010${String(7_000_000 + n).padStart(8, '0')}`,
          country: 'EG',
        },
      },
    });
    expect(placed.status, placed.text).toBeLessThan(300);
    const orderId: string = placed.json.data.order?.id ?? placed.json.data.id;
    const pay = await call('/payments/create', {
      method: 'POST',
      headers: h,
      body: { orderId, provider: 'cod' },
    });
    expect(pay.status, pay.text).toBe(200);
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(shop.storeId));
    const marked = await stub.moneyOp(
      shop.storeId,
      'codMarkPaid',
      JSON.stringify({ orderIds: [orderId] })
    );
    expect(marked.ok, JSON.stringify(marked)).toBe(true);
  }

  beforeAll(async () => {
    shop = await bootstrapMerchant('insights-stock');
    const now = Date.now();
    const product = (id: string, slug: string, inventory: number, hasVariants: boolean) => ({
      id,
      storeId: shop.storeId,
      name: slug,
      slug,
      price: 5000,
      inventory,
      status: 'active',
      hasVariants,
      createdAt: now,
      updatedAt: now,
    });
    const v = (id: string, productId: string, inventory: number, isActive = true) => ({
      id,
      productId,
      price: 5000,
      inventory,
      isActive,
      createdAt: now,
      updatedAt: now,
    });
    const seeded = await e.API.fetch(`${BASE}/internal/store-do/${shop.storeId}/seed`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer workers-test-seed-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        products: [
          product(ids.plain, 'plain-tee', 21, false),
          product(ids.variant, 'variant-tee', 0, true),
          product(ids.drift, 'drift-tee', -7, true), // the unused parent column that drifted negative
        ],
        variants: [
          v(variants.a, ids.variant, 3),
          v(variants.b, ids.variant, 2),
          v(variants.off, ids.variant, 100, false),
          v(variants.d1, ids.drift, 4),
          v(variants.d2, ids.drift, 6),
        ],
      }),
    });
    expect(seeded.status).toBe(200);
    await sell(ids.plain);
    await sell(ids.variant, variants.a);
    await sell(ids.drift, variants.d1);
    await authState('user:tv:super-stock', [['set', 'user:tv:super-stock', '0', {}]]);
    su = await accessToken({ userId: 'super-stock', jti: 'j-stock-su', role: 'super_admin' });
  }, 240_000);

  it('the velocity page and the Products list print the same stock for a plain product, a variant product and a drifted one', async () => {
    const list = await call(`/stores/${shop.storeId}/products?limit=100`, { token: shop.token });
    expect(list.status, list.text).toBe(200);
    const listed = new Map<string, number>(
      (list.json.data.products as Array<{ id: string; totalInventory: number }>).map(p => [
        p.id,
        p.totalInventory,
      ])
    );
    const velocity = await call(`/stores/${shop.storeId}/insights/products`, { token: su });
    expect(velocity.status, velocity.text).toBe(200);
    const rows = velocity.json.data.products as Array<{
      productId: string;
      stockOnHand: number | null;
    }>;
    expect(rows.map(r => r.productId).sort()).toEqual([ids.plain, ids.variant, ids.drift].sort());
    for (const r of rows)
      expect([r.productId, r.stockOnHand]).toEqual([r.productId, listed.get(r.productId)]);
    // and both equal the rule: the active variants' sum (the disabled 100 is not stock; the parent column is not read), the sale taken off
    const byId = new Map(rows.map(r => [r.productId, r.stockOnHand]));
    expect(byId.get(ids.plain)).toBe(20); // 21 - 1 sold
    expect(byId.get(ids.variant)).toBe(4); // (3 - 1) + 2, not +100
    expect(byId.get(ids.drift)).toBe(9); // (4 - 1) + 6, not -7
  });
});
