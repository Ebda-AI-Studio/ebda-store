/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// The cart must say what checkout will refuse: a line whose size was switched off, or a sizeless line on a product that
// has since got sizes, showed as a normal priced line and was refused only at the order. Over HTTP on the built Worker.
let shop: Merchant;
let n = 0;
const tag = () => `${Date.now().toString(36)}${++n}`;

const merchant = async (method: 'POST' | 'PUT', path: string, body: object) => {
  const r = await call(`/stores/${shop.storeId}/products${path}`, {
    method,
    token: shop.token,
    body,
  });
  expect(r.status, r.text).toBeLessThan(300);
  return r.json.data;
};

const newProduct = async () => {
  const d = await merchant('POST', '', {
    name: `Abaya ${tag()}`,
    price: 1000,
    status: 'active',
    inventory: 10,
  });
  return (d.product ?? d).id as string;
};

const addSize = async (productId: string) => {
  const d = await merchant('POST', `/${productId}/options`, {
    name: 'Size',
    values: [{ value: 'M' }],
  });
  const valueId = (d.option ?? d).values[0].id as string;
  const v = await merchant('POST', `/${productId}/variants`, {
    price: 1000,
    inventory: 5,
    optionValueIds: [valueId],
  });
  return (v.variant ?? v).id as string;
};

const addToCart = async (body: object, session = `sess-${tag()}`) => {
  const headers = { 'x-store-id': shop.storeId, 'x-session-id': session };
  const added = await call('/public/cart/items', { method: 'POST', headers, body });
  expect(added.status, added.text).toBeLessThan(300);
  return async () => {
    const r = await call('/public/cart', { headers });
    expect(r.status, r.text).toBe(200);
    return r.json.data.cart;
  };
};

// The reminder sweep is a cron; the guest's consent and the idle hour cannot be had over HTTP in a test.
const e = env as unknown as {
  API: { scheduled(o: { cron: string; scheduledTime?: Date }): Promise<unknown> };
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      query(storeId: string, q: unknown[]): Promise<{ ok: boolean; json?: string }>;
      mutate(storeId: string, m: unknown): Promise<{ ok: boolean }>;
    };
  };
};
const storeDo = () => e.STORE_DO.get(e.STORE_DO.idFromName(shop.storeId));

/** Give the cart a consented guest who left two hours ago, then run the reminder sweep. */
const sweepAfterAnIdleHour = async (cartId: string) => {
  const set = await storeDo().mutate(shop.storeId, {
    ops: [
      {
        model: 'Cart',
        op: 'update',
        args: {
          where: { id: cartId, storeId: shop.storeId },
          data: {
            guestEmail: 'guest@exit-test.invalid',
            guestEmailConsentAt: new Date(),
            lastActivityAt: new Date(Date.now() - 2 * 3_600_000),
          },
        },
      },
    ],
  });
  expect(set.ok).toBe(true);
  await e.API.scheduled({ cron: '*/30 * * * *', scheduledTime: new Date() });
};

const records = async (cartId: string) => {
  const found = await storeDo().query(shop.storeId, [
    { model: 'AbandonedCart', op: 'findMany', args: { where: { cartId } } },
  ]);
  const [rows] = JSON.parse(found.json!) as Array<
    Array<{
      status: string;
      cartTotal: number;
      cartItemCount: number;
      customerEmail: string | null;
    }>
  >;
  return rows;
};

describe('cart lines checkout would refuse (StoreDO shop)', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('refused-lines', {
      // the box test's plan switch, written before anything has cached this store's features
      afterCreate: async storeId => {
        const on = (id: string, key: string) =>
          (
            env as unknown as {
              PLATFORM_DB: {
                prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
              };
            }
          ).PLATFORM_DB.prepare(
            'INSERT INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, 1)'
          )
            .bind(id, storeId, key)
            .run();
        await on('refused-box', 'bundles');
        await on('refused-backorder', 'inventory.backorder');
      },
    });
  }, 120_000);

  it('flags a line whose size was switched off and leaves it out of the subtotal', async () => {
    const productId = await newProduct();
    const variantId = await addSize(productId);
    const read = await addToCart({ productId, variantId, quantity: 1 });
    expect(await read()).toMatchObject({ subtotal: 1000, items: [{ unavailable: false }] });

    await merchant('PUT', `/${productId}/variants/${variantId}`, { isActive: false });
    expect(await read()).toMatchObject({ subtotal: 0, items: [{ unavailable: true }] });
  });

  it('the reminder totals what the cart totals: 500, not 700, once a 200 product is unpublished', async () => {
    const product = async (price: number) => {
      const d = await merchant('POST', '', {
        name: `Piece ${tag()}`,
        price,
        status: 'active',
        inventory: 10,
      });
      return (d.product ?? d).id as string;
    };
    const abaya = await product(500);
    const scarf = await product(200);
    const session = `sess-${tag()}`;
    await addToCart({ productId: abaya, quantity: 1 }, session);
    const read = await addToCart({ productId: scarf, quantity: 1 }, session);
    await merchant('PUT', `/${scarf}`, { status: 'draft' });
    const cart = await read();
    expect(cart.subtotal).toBe(500);

    await sweepAfterAnIdleHour(cart.id);
    expect(await records(cart.id)).toMatchObject([{ cartTotal: 500, cartItemCount: 1 }]);
  });

  it('a box checkout refuses is marked and not counted, and an emptied cart writes no reminder record', async () => {
    const productId = await newProduct();
    const made = await call(`/stores/${shop.storeId}/bundles`, {
      method: 'POST',
      token: shop.token,
      body: {
        name: 'Box',
        slug: 'box',
        pricingType: 'fixed',
        pricingValue: 0,
        items: [{ productId, quantity: 1 }],
      },
    });
    expect(made.status, made.text).toBe(201);
    const session = `sess-${tag()}`;
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': session };
    const added = await call('/public/cart/bundles', {
      method: 'POST',
      headers,
      body: { bundleId: made.json.data.bundle.id, quantity: 1 },
    });
    expect(added.status, added.text).toBe(201);
    await merchant('PUT', `/${productId}`, { status: 'draft' });
    const cart = (await call('/public/cart', { headers })).json.data.cart;
    expect(cart.bundles).toMatchObject([{ available: 0, unavailable: true }]);
    expect(cart.subtotal).toBe(0);
    // the server's own answer to this cart: it is refused, never sold
    const order = await call('/public/orders', {
      method: 'POST',
      headers,
      body: {
        paymentMethod: 'cod',
        shippingAddress: {
          firstName: 'Mona',
          lastName: 'Guest',
          address1: '1 Test St',
          city: 'Cairo',
          country: 'EG',
          phone: '+201000000000',
        },
      },
    });
    expect(order.status, order.text).toBe(409);
    expect(order.text).toContain('BUNDLE_NOT_PURCHASABLE');

    // nothing to remind of: no 0-item record in the merchant's abandoned carts
    await sweepAfterAnIdleHour(cart.id);
    expect(await records(cart.id)).toEqual([]);

    // the box comes back: the same cart is picked up with its real total
    await merchant('PUT', `/${productId}`, { status: 'active' });
    await sweepAfterAnIdleHour(cart.id);
    expect(await records(cart.id)).toMatchObject([{ cartTotal: 1000, cartItemCount: 1 }]);
  });

  const stocked = async (inventory: number) => {
    const d = await merchant('POST', '', {
      name: `Stocked ${tag()}`,
      price: 1000,
      status: 'active',
      inventory,
    });
    return (d.product ?? d).id as string;
  };
  const guestOrder = (headers: Record<string, string>) =>
    call('/public/orders', {
      method: 'POST',
      headers,
      body: {
        paymentMethod: 'cod',
        shippingAddress: {
          firstName: 'Mona',
          lastName: 'Guest',
          address1: '1 Test St',
          city: 'Cairo',
          country: 'EG',
          phone: '+201000000000',
        },
      },
    });

  it('says how many are left when a line asks for more, and lets the shopper step down', async () => {
    const productId = await stocked(10);
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': `sess-${tag()}` };
    const read = await addToCart({ productId, quantity: 5 }, headers['x-session-id']);
    expect((await read()).items[0].stockLeft).toBeUndefined();

    await merchant('PUT', `/${productId}`, { inventory: 2 });
    const cart = await read();
    expect(cart.items).toMatchObject([{ stockLeft: 2, unavailable: false }]);
    expect((await guestOrder(headers)).status).toBeGreaterThanOrEqual(400);

    const down = await call(`/public/cart/items/${cart.items[0].id}`, {
      method: 'PUT',
      headers,
      body: { quantity: 4 },
    });
    expect(down.status, down.text).toBe(200);
    await merchant('PUT', `/${productId}`, { inventory: 0 });
    expect((await read()).items).toMatchObject([{ stockLeft: 0, unavailable: false }]);
  });

  it('a sold-out box is out of stock, not gone; a switched-off one is gone', async () => {
    const productId = await stocked(3);
    const made = await call(`/stores/${shop.storeId}/bundles`, {
      method: 'POST',
      token: shop.token,
      body: {
        name: 'Set',
        slug: `set-${tag()}`,
        pricingType: 'fixed',
        pricingValue: 0,
        items: [{ productId, quantity: 1 }],
      },
    });
    expect(made.status, made.text).toBe(201);
    const bundleId = made.json.data.bundle.id as string;
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': `sess-${tag()}` };
    const added = await call('/public/cart/bundles', {
      method: 'POST',
      headers,
      body: { bundleId, quantity: 3 },
    });
    expect(added.status, added.text).toBe(201);
    const bundles = async () => (await call('/public/cart', { headers })).json.data.cart.bundles;

    await merchant('PUT', `/${productId}`, { inventory: 2 });
    expect(await bundles()).toMatchObject([{ available: 2, unavailable: false }]);
    await merchant('PUT', `/${productId}`, { inventory: 0 });
    expect(await bundles()).toMatchObject([{ available: 0, unavailable: false }]);
    expect((await guestOrder(headers)).status).toBe(409);

    const off = await call(`/stores/${shop.storeId}/bundles/${bundleId}`, {
      method: 'PUT',
      token: shop.token,
      body: { isActive: false },
    });
    expect(off.status, off.text).toBeLessThan(300);
    expect(await bundles()).toMatchObject([{ unavailable: true }]);
  });

  it('a box whose short piece is on backorder is not short: the order takes it', async () => {
    const productId = await stocked(5);
    const made = await call(`/stores/${shop.storeId}/bundles`, {
      method: 'POST',
      token: shop.token,
      body: {
        name: 'Later',
        slug: `later-${tag()}`,
        pricingType: 'fixed',
        pricingValue: 0,
        items: [{ productId, quantity: 1 }],
      },
    });
    expect(made.status, made.text).toBe(201);
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': `sess-${tag()}` };
    const added = await call('/public/cart/bundles', {
      method: 'POST',
      headers,
      body: { bundleId: made.json.data.bundle.id, quantity: 2 },
    });
    expect(added.status, added.text).toBe(201);
    await merchant('PUT', `/${productId}`, { inventory: 1 });
    // the product edit ignores `allowBackorder`; the bulk switch is what sets it
    await merchant('POST', '/bulk-set-backorder', { enabled: true });
    try {
      const cart = (await call('/public/cart', { headers })).json.data.cart;
      expect(cart.bundles).toMatchObject([{ quantity: 2, available: 2, unavailable: false }]);
      expect((await guestOrder(headers)).status).toBeLessThan(300);
    } finally {
      await merchant('POST', '/bulk-set-backorder', { enabled: false });
    }
  });

  it('flags a sizeless line once the product has sizes', async () => {
    const productId = await newProduct();
    const read = await addToCart({ productId, quantity: 1 });
    await addSize(productId);
    expect(await read()).toMatchObject({ subtotal: 0, items: [{ unavailable: true }] });
  });
});
