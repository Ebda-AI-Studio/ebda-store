/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { beforeAll, describe, expect, it } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// Ruling P07-1 (b) on a Durable Object store, over HTTP: the first order empties the cart, so a retry finds it empty and the order is
// read back by its key. The same details return that order; other details are 409, never a "success" for what was sent first.
const ADDRESS = {
  firstName: 'Mona',
  lastName: 'Adel',
  address1: '1 Test St',
  city: 'Cairo',
  country: 'EG',
};
interface Body {
  paymentMethod: string;
  shippingAddress: Record<string, string>;
  notes?: string;
  locale?: string;
  expectedTotal?: number;
}
let shop: Merchant;
let productId = '';
let n = 0;

function shopper() {
  const i = ++n;
  const headers = {
    'x-store-id': shop.storeId,
    'x-session-id': `sess-key-changed-${i}`,
    'idempotency-key': `key-changed-${String(i).padStart(4, '0')}`,
  };
  const first: Body = {
    paymentMethod: 'cod',
    shippingAddress: { ...ADDRESS, phone: `+2010${String(8_100_000 + i).padStart(8, '0')}` },
  };
  const fill = async () => {
    const add = await call('/public/cart/items', {
      method: 'POST',
      headers,
      body: { productId, quantity: 1 },
    });
    expect(add.status, add.text).toBeLessThan(300);
  };
  const send = (body: Body) => call('/public/orders', { method: 'POST', headers, body });
  return { first, fill, send };
}
const idOf = (r: { json: { data: { order: { id: string } } } }) => r.json.data.order.id;

describe('a checkout sent again under the same key', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('key-changed');
    const r = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Key ring', price: 1000, status: 'active', inventory: 50 },
    });
    expect(r.status, r.text).toBe(201);
    productId = (r.json.data.product ?? r.json.data).id as string;
  }, 120_000);

  it('the same details: the same order, and no second one', async () => {
    const s = shopper();
    await s.fill();
    const placed = await s.send(s.first);
    expect(placed.status, placed.text).toBe(201);
    const again = await s.send(s.first);
    expect(again.status, again.text).toBe(201);
    expect(idOf(again)).toBe(idOf(placed));
  });

  it('a difference that changes nothing (spaces, Arabic digits, language, the total on screen) is the same order', async () => {
    const s = shopper();
    await s.fill();
    const placed = await s.send(s.first);
    expect(placed.status, placed.text).toBe(201);
    const again = await s.send({
      ...s.first,
      locale: 'ar',
      expectedTotal: 1,
      shippingAddress: { ...s.first.shippingAddress, address1: ' ١  Test St ' },
    });
    expect(again.status, again.text).toBe(201);
    expect(idOf(again)).toBe(idOf(placed));
  });

  const changes: Array<[string, (b: Body) => Body]> = [
    [
      'another address',
      b => ({ ...b, shippingAddress: { ...b.shippingAddress, address1: '9 Other St' } }),
    ],
    [
      'another phone',
      b => ({ ...b, shippingAddress: { ...b.shippingAddress, phone: '+201099999999' } }),
    ],
    ['another payment method', b => ({ ...b, paymentMethod: 'instapay' })],
    ['another note to the shop', b => ({ ...b, notes: 'Ring the bell' })],
  ];
  it.each(changes)('%s: 409 that names the first order, never a success', async (_name, change) => {
    const s = shopper();
    await s.fill();
    const placed = await s.send(s.first);
    expect(placed.status, placed.text).toBe(201);
    const changed = await s.send(change(s.first));
    expect(changed.status, changed.text).toBe(409);
    expect(changed.json.error).toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      details: {
        reason: 'changed',
        cartClaimed: true,
        orderNumber: placed.json.data.order.orderNumber,
      },
    });
    // the refusal repeats nothing that was typed
    expect(changed.text).not.toContain('Test St');
    expect(changed.text).not.toContain('Other St');
    // the way on: the first details still answer the first order
    const back = await s.send(s.first);
    expect(back.status, back.text).toBe(201);
    expect(idOf(back)).toBe(idOf(placed));
  });

  it('two submits at the same moment give one order', async () => {
    const s = shopper();
    await s.fill();
    const both = await Promise.all([s.send(s.first), s.send(s.first)]);
    const ok = both.filter(r => r.status === 201);
    expect(ok.length, both.map(r => r.text).join('\n')).toBeGreaterThan(0);
    expect(new Set(ok.map(idOf)).size).toBe(1);
    const later = await s.send(s.first);
    expect(later.status, later.text).toBe(201);
    expect(idOf(later)).toBe(idOf(ok[0]!));
  });

  it('the stored fingerprint of the request is never in an answer', async () => {
    const s = shopper();
    await s.fill();
    const placed = await s.send(s.first);
    expect(placed.status, placed.text).toBe(201);
    expect(placed.text).not.toContain('checkoutRequestHash');
    const again = await s.send(s.first);
    expect(again.text).not.toContain('checkoutRequestHash');
  });
});
