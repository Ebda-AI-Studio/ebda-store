/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * A review link on a shop's own host. The storefront names the store of the host it was opened on (X-Store-ID); the API stays
 * strict and never guesses it from the order id. A delivered order and a real signed link: the page data loads, the review is stored
 * once as pending for the right store, and the same link on ANOTHER shop's host is refused. The call with no store (what the page and
 * the form sent before) is a 400 STORE_NOT_RESOLVED.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/review-link-own-shop.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createHmac, hkdfSync } from 'node:crypto';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doRead } from './do-read';

const ENCRYPTION_KEY = '0000000000000000000000000000000000000000000000000000000000000000';
/** The signed link's token, exactly as lib/review-token.ts signs it (HMAC over order:product, key derived from ENCRYPTION_KEY). */
function reviewToken(orderId: string, productId: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', ENCRYPTION_KEY, 'ebda:derived-secret', 'ebda:review-link-mac:v1', 32)
  );
  return createHmac('sha256', key).update(`${orderId}:${productId}`).digest('hex');
}

let shop: Merchant;
let other: Merchant;
let productId = '';
let orderId = '';
let token = '';

const ADDRESS = {
  firstName: 'Mona',
  lastName: 'Adel',
  address1: '1 Test St',
  city: 'Cairo',
  phone: '+201012345678',
  country: 'EG',
};
const canSubmit = (headers: Record<string, string>) =>
  call(`/public/reviews/can-submit?orderId=${orderId}&productId=${productId}&token=${token}`, {
    headers,
  });
const submit = (headers: Record<string, string>, language: 'en' | 'ar' = 'en') =>
  call('/public/reviews/submit', {
    method: 'POST',
    headers,
    body: {
      orderId,
      productId,
      token,
      rating: 5,
      title: null,
      body: 'Lovely shirt, fits well and arrived fast.',
      language,
    },
  });

describe('review link on the shop it belongs to', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('rv-shop');
    other = await bootstrapMerchant('rv-other');
    const p = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Cotton shirt', price: 1000, status: 'active', inventory: 10 },
    });
    expect(p.status, p.text).toBe(201);
    productId = (p.json.data.product ?? p.json.data).id;
    const headers = { 'x-store-id': shop.storeId, 'x-session-id': `sess-${crypto.randomUUID()}` };
    await call('/public/cart/items', { method: 'POST', headers, body: { productId, quantity: 1 } });
    const placed = await call('/public/orders', {
      method: 'POST',
      headers,
      body: { paymentMethod: 'cod', shippingAddress: ADDRESS },
    });
    expect(placed.status, placed.text).toBeLessThan(300);
    orderId = placed.json.data.order?.id ?? placed.json.data.id;
    const delivered = await call(`/stores/${shop.storeId}/orders/${orderId}/status`, {
      method: 'PUT',
      token: shop.token,
      body: { status: 'delivered' },
    });
    expect(delivered.status, delivered.text).toBeLessThan(300);
    token = reviewToken(orderId, productId);
  }, 180_000);

  it('a call that names no store (the old page and form) is refused 400 STORE_NOT_RESOLVED', async () => {
    const a = await canSubmit({});
    expect(a.status).toBe(400);
    expect(a.json.error?.code ?? a.json.error).toBe('STORE_NOT_RESOLVED');
    const b = await submit({});
    expect(b.status).toBe(400);
  });

  it('the same link on ANOTHER shop host is refused, and nothing is stored', async () => {
    const a = await canSubmit({ 'x-store-id': other.storeId });
    expect(a.status).toBe(404);
    expect(a.json.error).toBe('ORDER_NOT_FOUND');
    const b = await submit({ 'x-store-id': other.storeId });
    expect(b.status, b.text).toBeGreaterThanOrEqual(400);
    expect(await doRead(other.storeId, 'Review', {})).toEqual([]);
    expect(await doRead(shop.storeId, 'Review', {})).toEqual([]);
  });

  it('the page data loads on the shop host (X-Store-ID, and the <slug> host alone)', async () => {
    const byId = await canSubmit({ 'x-store-id': shop.storeId });
    expect(byId.status, byId.text).toBe(200);
    expect(byId.json.ok).toBe(true);
    expect(byId.json.product.id).toBe(productId);
    const byHost = await canSubmit({ 'x-store-domain': `${shop.slug}.ebda.app` });
    expect(byHost.status, byHost.text).toBe(200);
  });

  it('the review is stored once, pending, for the right store (English and Arabic text)', async () => {
    const ar = await submit({ 'x-store-id': shop.storeId }, 'ar');
    expect(ar.status, ar.text).toBe(200);
    expect(ar.json.ok).toBe(true);
    const rows = await doRead<{
      storeId: string;
      status: string;
      orderId: string;
      language: string;
    }>(shop.storeId, 'Review', {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      storeId: shop.storeId,
      status: 'pending',
      orderId,
      language: 'ar',
    });
    const again = await submit({ 'x-store-id': shop.storeId }, 'en');
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(await doRead(shop.storeId, 'Review', {})).toHaveLength(1);
  });
});
