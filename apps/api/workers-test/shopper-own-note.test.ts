/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { beforeAll, describe, expect, it } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// On the built Worker and the store's Durable Object: what the shopper types at checkout is stored apart from the store's internal
// notes, comes back to the shopper and on the invoice, and the retry key still compares the whole request.
const LINE = 'Delivery: Today, Lunch (12:00 PM–2:00 PM)';
const TYPED = 'ring twice, the bell is broken';
const STAFF = 'Delivery: refused the last parcel';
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

async function shopper() {
  const i = ++n;
  const headers = {
    'x-store-id': shop.storeId,
    'x-session-id': `sess-own-note-${i}`,
    'idempotency-key': `own-note-${String(i).padStart(4, '0')}`,
  };
  const add = await call('/public/cart/items', {
    method: 'POST',
    headers,
    body: { productId, quantity: 1 },
  });
  expect(add.status, add.text).toBeLessThan(300);
  const phone = `+2010${String(8_300_000 + i).padStart(8, '0')}`;
  const send = (body: { notes?: string; customerNotes?: string }) =>
    call('/public/orders', {
      method: 'POST',
      headers,
      body: { paymentMethod: 'cod', shippingAddress: { ...ADDRESS, phone }, ...body },
    });
  const place = async (body: { notes?: string; customerNotes?: string }) => {
    const res = await send(body);
    expect(res.status, res.text).toBe(201);
    return { id: res.json.data.order.id as string, viewToken: res.json.data.viewToken as string };
  };
  const read = (id: string, viewToken?: string) =>
    call(`/public/orders/${id}`, {
      headers: {
        'x-store-id': shop.storeId,
        'x-session-id': `sess-own-note-reader-${i}`,
        ...(viewToken ? { 'x-order-view-token': viewToken } : {}),
      },
    });
  return { send, place, read };
}
/** The order as the merchant's own screens read it. */
const merchantOrder = async (id: string) => {
  const res = await call(`/stores/${shop.storeId}/orders/${id}`, { token: shop.token });
  expect(res.status, res.text).toBe(200);
  const { notes, customerNotes } = res.json.data.order;
  return { notes: notes ?? null, customerNotes: customerNotes ?? null };
};
const invoice = async (id: string) => {
  const res = await call(`/stores/${shop.storeId}/orders/${id}/invoice?locale=en`, {
    token: shop.token,
  });
  expect(res.status, res.text.slice(0, 300)).toBe(200);
  return res.text;
};

describe("the shopper's own checkout note", () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('own-note');
    const r = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Key ring', price: 1000, status: 'active', inventory: 50 },
    });
    expect(r.status, r.text).toBe(201);
    productId = (r.json.data.product ?? r.json.data).id as string;
  }, 120_000);

  it('is stored apart; the merchant sees it once, the shopper and the invoice see it too', async () => {
    const s = await shopper();
    const o = await s.place({ notes: `${LINE}\n${TYPED}`, customerNotes: TYPED });
    expect(await merchantOrder(o.id)).toEqual({ notes: LINE, customerNotes: TYPED });

    const own = await s.read(o.id, o.viewToken);
    expect(own.json.data.order, own.text).toMatchObject({ customerNotes: TYPED });
    expect(own.json.data.order).not.toHaveProperty('notes');
    const stranger = await s.read(o.id);
    expect(stranger.text).not.toContain(TYPED);

    const paper = await invoice(o.id);
    expect(paper).toContain('Order notes');
    expect(paper).toContain(TYPED);
  });

  it('without a delivery line nothing is left in the internal notes', async () => {
    const s = await shopper();
    const o = await s.place({ notes: TYPED, customerNotes: TYPED });
    expect(await merchantOrder(o.id)).toEqual({ notes: null, customerNotes: TYPED });
  });

  it('a page from before the field: the note stays internal, as today', async () => {
    const s = await shopper();
    const o = await s.place({ notes: `${LINE}\n${TYPED}` });
    expect(await merchantOrder(o.id)).toEqual({ notes: `${LINE}\n${TYPED}`, customerNotes: null });
    expect((await s.read(o.id, o.viewToken)).text).not.toContain(TYPED);
    expect(await invoice(o.id)).not.toContain(TYPED);
  });

  it('the same key and note answer the first order, another note is refused as changed', async () => {
    const s = await shopper();
    const first = { notes: `${LINE}\n${TYPED}`, customerNotes: TYPED };
    const o = await s.place(first);
    expect((await s.place(first)).id).toBe(o.id);
    const other = await s.send({
      notes: `${LINE}\nleave it outside`,
      customerNotes: 'leave it outside',
    });
    expect(other.status, other.text).toBe(409);
    expect(other.json.error).toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      details: { reason: 'changed' },
    });
    expect(await merchantOrder(o.id)).toEqual({ notes: LINE, customerNotes: TYPED });
  });

  it('a phone order: the staff text never reaches the shopper field or the invoice', async () => {
    const made = await call(`/stores/${shop.storeId}/orders/admin`, {
      method: 'POST',
      token: shop.token,
      body: {
        items: [{ productId, quantity: 1 }],
        shippingAddress: { ...ADDRESS, phone: '+201008399999' },
        paymentMethod: 'cod',
        notes: STAFF,
      },
    });
    expect(made.status, made.text).toBe(200);
    const id = (made.json.data.order ?? made.json.data).id as string;
    expect(await merchantOrder(id)).toEqual({ notes: STAFF, customerNotes: null });
    expect(await invoice(id)).not.toContain(STAFF);
  });
});
