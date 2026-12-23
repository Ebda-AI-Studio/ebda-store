/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doRead } from './do-read';

// Row 3837: a product whose personal text is required could still be ordered without it, through a merchant's manual order
// (and the assistant, which places the same one), and as a piece of a box, which has no field for it.
const FIELD = { enabled: true, label: 'Name', labelAr: 'الاسم', required: true, maxLength: 12 };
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
const address = () => ({
  firstName: 'Mona',
  lastName: 'Adel',
  address1: '1 Test St',
  city: 'Cairo',
  country: 'EG',
  phone: `+2010${String(5_000_000 + ++n).padStart(8, '0')}`,
});
const manualOrder = (items: object[]) =>
  call(`/stores/${shop.storeId}/orders/admin`, {
    method: 'POST',
    token: shop.token,
    body: { items, shippingAddress: address(), paymentMethod: 'cod' },
  });
const linesOf = (productId: string) =>
  doRead<{ personalisation: string | null }>(shop.storeId, 'OrderItem', { where: { productId } });
const stockOf = async (id: string) =>
  (await doRead<{ inventory: number }>(shop.storeId, 'Product', { where: { id } }))[0]!.inventory;

const expectRefused = async (
  res: Awaited<ReturnType<typeof call>>,
  productId: string,
  inBox = false
) => {
  expect(res.status, res.text).toBe(400);
  expect(res.json.error.code).toBe('PERSONALISATION_REQUIRED');
  expect(res.json.error.details.productIds).toEqual([productId]);
  expect(res.json.error.details.messageAr).toMatch(/[\u0600-\u06FF]/);
  expect(Boolean(res.json.error.details.products[0].inBox)).toBe(inBox);
  expect(await linesOf(productId), 'no order line').toEqual([]);
  expect(await stockOf(productId), 'stock did not move').toBe(10);
};

describe('required personal text on every order path (StoreDO shop)', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('perso-paths', {
      // boxes are a plan switch: written before anything has cached this store's features
      afterCreate: async storeId => {
        await (
          env as unknown as {
            PLATFORM_DB: {
              prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
            };
          }
        ).PLATFORM_DB.prepare(
          'INSERT INTO store_features (id, store_id, feature_key, enabled, enabled_at) VALUES (?1, ?2, ?3, 1, 1)'
        )
          .bind('perso-boxes', storeId, 'bundles')
          .run();
      },
    });
  }, 120_000);

  it('a manual order without the text is refused', async () => {
    const productId = await newProduct(FIELD);
    await expectRefused(await manualOrder([{ productId, quantity: 1 }]), productId);
  });

  it('a manual order with the text is taken and carries it', async () => {
    const productId = await newProduct(FIELD);
    const res = await manualOrder([{ productId, quantity: 1, note: ' سارة ' }]);
    expect(res.status, res.text).toBe(200); // the manual-order route answers 200
    expect((await linesOf(productId)).map(l => l.personalisation)).toEqual(['سارة']);
  });

  it('a manual order with a text longer than the field is refused', async () => {
    const productId = await newProduct(FIELD);
    const res = await manualOrder([{ productId, quantity: 1, note: 'x'.repeat(13) }]);
    expect(res.status, res.text).toBe(400);
    expect(res.json.error.code).toBe('PERSONALISATION_TOO_LONG');
    expect(await linesOf(productId)).toEqual([]);
  });

  it('a box holding such a product is refused when it is added: a box has nowhere to write it', async () => {
    const productId = await newProduct(FIELD);
    const bundleId = await newBox(productId, await newProduct());
    const added = await addBox(bundleId, `sess-${tag()}`);
    expect(added.status, added.text).toBe(422);
    expect(added.json.error).toBe('bundle_needs_text');
  });

  it('a box added before the text became required is refused at checkout', async () => {
    const productId = await newProduct({ ...FIELD, required: false });
    const bundleId = await newBox(productId, await newProduct());
    const session = `sess-${tag()}`;
    const added = await addBox(bundleId, session);
    expect(added.status, added.text).toBe(201);
    const changed = await call(`/stores/${shop.storeId}/products/${productId}`, {
      method: 'PUT',
      token: shop.token,
      body: { personalisation: FIELD },
    });
    expect(changed.status, changed.text).toBe(200);
    const order = await call('/public/orders', {
      method: 'POST',
      headers: { 'x-store-id': shop.storeId, 'x-session-id': session },
      body: { paymentMethod: 'cod', shippingAddress: address() },
    });
    await expectRefused(order, productId, true);
  });
});

const addBox = (bundleId: string, session: string) =>
  call('/public/cart/bundles', {
    method: 'POST',
    headers: { 'x-store-id': shop.storeId, 'x-session-id': session },
    body: { bundleId, quantity: 1 },
  });
const newBox = async (productId: string, other: string) => {
  const box = await call(`/stores/${shop.storeId}/bundles`, {
    method: 'POST',
    token: shop.token,
    body: {
      name: `Box ${tag()}`,
      slug: `box-${tag()}`,
      pricingType: 'fixed_price',
      pricingValue: 1500,
      items: [
        { productId, quantity: 1 },
        { productId: other, quantity: 1 },
      ],
    },
  });
  expect(box.status, box.text).toBe(201);
  return (box.json.data.bundle ?? box.json.data).id as string;
};
