/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// M11 (register row 1083): the two checkout Idempotency-Key rules of tests/integration/order-checkout-idempotency.test.ts that live in
// the service, not in the DO: a malformed key is a 400 (never silently ignored) and the key is bound to the cart SESSION (another
// session using the same key creates its own order). The DO side (changed request, replay, cart claim) is in workers-do/orders.test.ts.
const ADDRESS = {
  firstName: 'Mona',
  lastName: 'Adel',
  address1: '1 Test St',
  city: 'Cairo',
  country: 'EG',
};
let shop: Merchant;
let productId = '';
let n = 0;
const tag = () => `${Date.now().toString(36)}${++n}`;

const place = async (key: string | undefined, sessionId = `sess-${tag()}`) => {
  const headers: Record<string, string> = { 'x-store-id': shop.storeId, 'x-session-id': sessionId };
  const add = await call('/public/cart/items', {
    method: 'POST',
    headers,
    body: { productId, quantity: 1 },
  });
  expect(add.status, add.text).toBeLessThan(300);
  return call('/public/orders', {
    method: 'POST',
    headers: key ? { ...headers, 'idempotency-key': key } : headers,
    body: {
      paymentMethod: 'cod',
      shippingAddress: { ...ADDRESS, phone: `+2010${String(2_000_000 + n++).padStart(8, '0')}` },
    },
  });
};
const orderIdOf = (res: { json: any }) =>
  (res.json.data.order?.id ?? res.json.data.id ?? res.json.data.orderId) as string;

describe('checkout Idempotency-Key on the Worker', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('idk-shop');
    const r = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: `Idem ${tag()}`, price: 1000, status: 'active', inventory: 50 },
    });
    expect(r.status, r.text).toBe(201);
    productId = (r.json.data.product ?? r.json.data).id as string;
  }, 120_000);

  it('a malformed Idempotency-Key is a 400, not silently ignored', async () => {
    for (const bad of ['x', 'has space in it!']) {
      const res = await place(bad);
      expect(res.status, res.text).toBe(400);
      expect(res.json.error.code).toBe('INVALID_IDEMPOTENCY_KEY');
    }
  });

  it('the key is bound to the SESSION: another session using the same key creates its own order', async () => {
    const key = `shared-key-${tag()}`;
    const a = await place(key);
    const b = await place(key);
    expect(a.status, a.text).toBeLessThan(300);
    expect(b.status, b.text).toBeLessThan(300);
    expect(orderIdOf(a)).toBeTruthy();
    expect(orderIdOf(b)).not.toBe(orderIdOf(a));
  });

  describe('a retry in the SAME session after the order was placed (the answer was lost, so the page sends the key again)', () => {
    type Attempt = { sessionId: string; key: string; phone: string };
    const submit = (a: Attempt, address1 = ADDRESS.address1) =>
      call('/public/orders', {
        method: 'POST',
        headers: {
          'x-store-id': shop.storeId,
          'x-session-id': a.sessionId,
          'idempotency-key': a.key,
        },
        body: { paymentMethod: 'cod', shippingAddress: { ...ADDRESS, address1, phone: a.phone } },
      });
    const placed = async () => {
      const sessionId = `sess-${tag()}`;
      const key = `retry-key-${tag()}`;
      const phone = `+2010${String(3_000_000 + n++).padStart(8, '0')}`; // its own phone: the open-order cap is per phone
      const add = await call('/public/cart/items', {
        method: 'POST',
        headers: { 'x-store-id': shop.storeId, 'x-session-id': sessionId },
        body: { productId, quantity: 1 },
      });
      expect(add.status, add.text).toBeLessThan(300);
      const attempt: Attempt = { sessionId, key, phone };
      const first = await submit(attempt);
      expect(first.status, first.text).toBeLessThan(300);
      return { attempt, orderId: orderIdOf(first) };
    };

    it('the identical request returns the first order', async () => {
      const p = await placed();
      const again = await submit(p.attempt);
      expect(again.status, again.text).toBeLessThan(300);
      expect(orderIdOf(again)).toBe(p.orderId);
    });

    // GAP (a real product fault, found porting the Postgres case "a retry of the SAME key whose request CHANGED (other address)"):
    // on a StoreDO shop the replay compares the customer and the lines only, so a changed ADDRESS answers with the FIRST order
    // instead of 409 IDEMPOTENCY_CONFLICT (the rule `checkoutRequestHash` states). `it.fails` turns red when the checkout is fixed:
    // make it a plain `it` then.
    it.fails('a changed address is 409 IDEMPOTENCY_CONFLICT, not the first order', async () => {
      const p = await placed();
      const again = await submit(p.attempt, '2 Other St');
      expect([again.status, again.json?.error?.code]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    });
  });
});
