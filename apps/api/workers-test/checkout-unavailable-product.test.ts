/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// Row 3834: on a StoreDO shop the refusal of a product that is no longer sold lost its `details`, so the checkout could not
// name the product and the shopper had to find it by removing lines. Over HTTP on the built Worker, as the storefront calls it.
let shop: Merchant;
let n = 0;
const tag = () => `${Date.now().toString(36)}${++n}`;

const newProduct = async () => {
  const r = await call(`/stores/${shop.storeId}/products`, {
    method: 'POST',
    token: shop.token,
    body: { name: `Abaya ${tag()}`, price: 1000, status: 'active', inventory: 10 },
  });
  expect(r.status, r.text).toBe(201);
  return (r.json.data.product ?? r.json.data).id as string;
};

describe('checkout of a product that is no longer sold (StoreDO shop)', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('gone-product');
  }, 120_000);

  it.each([1, 2])('the quote and the order name all %i refused products', async count => {
    const kept = await newProduct();
    const gone: string[] = [];
    for (let i = 0; i < count; i++) gone.push(await newProduct());
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': `sess-${tag()}` };
    for (const productId of [kept, ...gone]) {
      const added = await call('/public/cart/items', {
        method: 'POST',
        headers,
        body: { productId, quantity: 1 },
      });
      expect(added.status, added.text).toBeLessThan(300);
    }
    for (const productId of gone) {
      const unpublished = await call(`/stores/${shop.storeId}/products/${productId}`, {
        method: 'PUT',
        token: shop.token,
        body: { status: 'draft' },
      });
      expect(unpublished.status, unpublished.text).toBe(200);
    }

    const body = {
      paymentMethod: 'cod',
      shippingAddress: {
        firstName: 'Mona',
        lastName: 'Adel',
        address1: '1 Test St',
        city: 'Cairo',
        country: 'EG',
        phone: '+201004000001',
      },
    };
    for (const path of ['/public/orders/quote', '/public/orders']) {
      const res = await call(path, { method: 'POST', headers, body });
      expect(res.status, res.text).toBe(409);
      expect(res.json.error.code).toBe('PRODUCT_NO_LONGER_AVAILABLE');
      expect([...(res.json.error.details?.productIds ?? [])].sort()).toEqual([...gone].sort());
    }
  });
});
