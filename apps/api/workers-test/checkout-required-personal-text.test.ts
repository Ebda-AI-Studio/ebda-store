/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doCreate, doRead } from './do-read';

// P1 2026-12-22: on a StoreDO shop the checkout refused EVERY product whose personal text is required, also when the shopper had
// typed it (OrderService.createOnDo never looked at the line's note), so such a product could not be bought. Over HTTP on the built
// Worker, as the storefront calls it. Also ports the refusal of tests/integration/order-personalisation-http.test.ts.
const FIELD = { enabled: true, label: 'Name', labelAr: 'الاسم', maxLength: 12 };
let shop: Merchant;
let n = 0;
const tag = () => `${Date.now().toString(36)}${++n}`;

const newProduct = async (personalisation?: object) => {
  const r = await call(`/stores/${shop.storeId}/products`, {
    method: 'POST',
    token: shop.token,
    body: {
      name: `Abaya ${tag()}`,
      price: 1000,
      status: 'active',
      inventory: 10,
      ...(personalisation ? { personalisation } : {}),
    },
  });
  expect(r.status, r.text).toBe(201);
  return (r.json.data.product ?? r.json.data).id as string;
};
const makeRequired = async (productId: string) => {
  const r = await call(`/stores/${shop.storeId}/products/${productId}`, {
    method: 'PUT',
    token: shop.token,
    body: { personalisation: { ...FIELD, required: true } },
  });
  expect(r.status, r.text).toBe(200);
};

const newShopper = () => {
  const sessionId = `sess-${tag()}`;
  const headers = { 'x-store-id': shop.storeId, 'x-session-id': sessionId };
  // its own phone: the open-order cap is per phone
  const phone = `+2010${String(4_000_000 + ++n).padStart(8, '0')}`;
  const body = {
    paymentMethod: 'cod',
    shippingAddress: {
      firstName: 'Mona',
      lastName: 'Adel',
      address1: '1 Test St',
      city: 'Cairo',
      country: 'EG',
      phone,
    },
  };
  return {
    sessionId,
    add: (productId: string, note?: string) =>
      call('/public/cart/items', {
        method: 'POST',
        headers,
        body: { productId, quantity: 1, ...(note === undefined ? {} : { note }) },
      }),
    quote: () => call('/public/orders/quote', { method: 'POST', headers, body }),
    order: () => call('/public/orders', { method: 'POST', headers, body }),
  };
};
type Shopper = ReturnType<typeof newShopper>;

const added = async (s: Shopper, productId: string, note?: string) => {
  const r = await s.add(productId, note);
  expect(r.status, r.text).toBeLessThan(300);
};
const stockOf = async (id: string) =>
  (await doRead<{ inventory: number }>(shop.storeId, 'Product', { where: { id } }))[0]!.inventory;
const linesOf = (productId: string) =>
  doRead<{ personalisation: string | null }>(shop.storeId, 'OrderItem', { where: { productId } });

const expectRefused = async (s: Shopper, productId: string) => {
  for (const res of [await s.quote(), await s.order()]) {
    expect(res.status, res.text).toBe(400);
    expect(res.json.error.code).toBe('PERSONALISATION_REQUIRED');
    // one entry: only the line WITHOUT text is named
    expect(res.json.error.details.productIds).toEqual([productId]);
  }
  expect(await linesOf(productId), 'no order line').toEqual([]);
  expect(await stockOf(productId), 'stock did not move').toBe(10);
};

describe('checkout of a product with personal text (StoreDO shop)', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('perso-req');
  }, 120_000);

  it('required and filled in: the total is quoted, the order is created and carries the text', async () => {
    const productId = await newProduct({ ...FIELD, required: true });
    const s = newShopper();
    await added(s, productId, ' سارة ');
    const quote = await s.quote();
    expect(quote.status, quote.text).toBe(200);
    const order = await s.order();
    expect(order.status, order.text).toBe(201);
    expect((await linesOf(productId)).map(l => l.personalisation)).toEqual(['سارة']);
    expect(await stockOf(productId)).toBe(9);
  });

  it('required, two lines with their own text: one order with both texts', async () => {
    const productId = await newProduct({ ...FIELD, required: true });
    const s = newShopper();
    await added(s, productId, 'Sara');
    await added(s, productId, 'Omar');
    const order = await s.order();
    expect(order.status, order.text).toBe(201);
    expect((await linesOf(productId)).map(l => l.personalisation).sort()).toEqual(['Omar', 'Sara']);
    expect(await stockOf(productId)).toBe(8);
  });

  it('required and empty, or only spaces: the cart refuses the line', async () => {
    const productId = await newProduct({ ...FIELD, required: true });
    for (const note of [undefined, '', '   ']) {
      const r = await newShopper().add(productId, note);
      expect(r.status, r.text).toBe(400);
      expect(r.json.error.code).toBe('PERSONALISATION_REQUIRED');
    }
  });

  it('a line added without text before the field became required: refused, no stock moves', async () => {
    const productId = await newProduct({ ...FIELD, required: false });
    const s = newShopper();
    await added(s, productId);
    await makeRequired(productId);
    await expectRefused(s, productId);
  });

  it('a stored line whose text is only spaces or invisible characters: refused, no stock moves', async () => {
    for (const note of ['   ', '\u200F \u200B']) {
      const productId = await newProduct({ ...FIELD, required: true });
      const s = newShopper();
      await added(s, await newProduct()); // opens the cart
      const [cart] = await doRead<{ id: string }>(shop.storeId, 'Cart', {
        where: { sessionId: s.sessionId },
      });
      // the cart route cleans a note, so such a row can only be written straight into the shop's storage
      await doCreate(shop.storeId, 'CartItem', {
        cartId: cart!.id,
        productId,
        quantity: 1,
        note,
        updatedAt: new Date(),
      });
      await expectRefused(s, productId);
    }
  });

  it('two lines of one product, one with and one without text: refused, no stock moves', async () => {
    const productId = await newProduct({ ...FIELD, required: false });
    const s = newShopper();
    await added(s, productId, 'Sara');
    await added(s, productId);
    await makeRequired(productId);
    await expectRefused(s, productId);
  });

  it('optional text: bought with it and without it', async () => {
    const productId = await newProduct({ ...FIELD, required: false });
    for (const [note, kept] of [
      ['Sara', 'Sara'],
      [undefined, null],
    ] as const) {
      const s = newShopper();
      await added(s, productId, note);
      const order = await s.order();
      expect(order.status, order.text).toBe(201);
      const notes = (await linesOf(productId)).map(l => l.personalisation);
      expect(notes).toContain(kept);
    }
    expect(await linesOf(productId)).toHaveLength(2);
    expect(await stockOf(productId)).toBe(8);
  });
});
