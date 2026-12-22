/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { beforeAll, describe, expect, it } from 'vitest';
import { accessToken, authState } from './helpers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';

// WISHLIST-UNIT-1222 + WISHLIST-HEART-1222 on the built Worker and the store's Durable Object: both wishlist reads send piastres, as the
// product list does, and `?view=ids` tells the hearts of a page which products are saved.
let shop: Merchant;
let scarf: string;
let token: string;
const shopper = crypto.randomUUID();
const PRICE = 25_000;

const mine = (path: string, init: { method?: string; body?: unknown; token?: string } = {}) =>
  call(path, { token, ...init, headers: { 'x-store-id': shop.storeId } });
const signIn = async (userId: string) => {
  await authState(`user:tv:${userId}`, [['set', `user:tv:${userId}`, '0', {}]]);
  return accessToken({ userId, jti: `j-${userId}`, role: 'customer', storeId: shop.storeId });
};

describe('a shopper wishlist on the Worker', () => {
  beforeAll(async () => {
    shop = await bootstrapMerchant('wish');
    const made = await call(`/stores/${shop.storeId}/products`, {
      method: 'POST',
      token: shop.token,
      body: { name: 'Scarf', price: PRICE, status: 'active', inventory: 5 },
    });
    expect(made.status, made.text).toBe(201);
    scarf = (made.json.data.product ?? made.json.data).id as string;
    token = await signIn(shopper);
  }, 120_000);

  it('knows nothing saved before the first save', async () => {
    const res = await mine('/wishlist?view=ids');
    expect(res.status, res.text).toBe(200);
    expect(res.json.data).toEqual({ items: [], isPublic: false });
  });

  it('sends the price as stored, on the answer to the save, the list and the shared list', async () => {
    const saved = await mine('/wishlist', { method: 'POST', body: { productId: scarf } });
    expect(saved.status, saved.text).toBe(201);
    expect(saved.json.data.item.product.price).toBe(PRICE);

    const list = await mine('/wishlist');
    expect(list.json.data.items[0].product, list.text).toMatchObject({ id: scarf, price: PRICE });

    await mine('/wishlist/visibility', { method: 'PUT', body: { isPublic: true } });
    const shared = await call(`/public/${shop.storeId}/wishlist/${shopper}`);
    expect(shared.json?.data?.items?.[0]?.product, shared.text).toMatchObject({ price: PRICE });
  });

  it('names the saved product by id, to its owner alone', async () => {
    const ids = await mine('/wishlist?view=ids');
    expect(ids.json.data.items, ids.text).toEqual([
      { id: expect.any(String), product: { id: scarf } },
    ]);
    const other = await mine('/wishlist?view=ids', { token: await signIn(crypto.randomUUID()) });
    expect(other.json.data.items, other.text).toEqual([]);
    expect((await mine('/wishlist?view=ids', { token: undefined })).status).toBe(401);
  });

  it('forgets it once the heart removes it', async () => {
    const gone = await mine(`/wishlist/product/${scarf}`, { method: 'DELETE' });
    expect(gone.status, gone.text).toBe(200);
    expect((await mine('/wishlist?view=ids')).json.data.items).toEqual([]);
  });
});
