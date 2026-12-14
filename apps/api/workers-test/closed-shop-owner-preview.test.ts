/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * CLOSED-SHOP-OWNER-PREVIEW-1 (register row "CLOSED SHOP: THE EDITOR PREVIEW SHOWS NO PRODUCTS AND NO CATEGORIES").
 *
 * A shop that has not opened yet (`status = 'inactive'`) is invisible to shoppers. Its editor canvas resolves the store
 * through the editor token (`x-builder-preview-token`, minted by the signed-in owner/staff), but every catalogue read
 * resolved the store through the active-only public resolver, so the canvas showed «Your products will show here».
 *
 * The owner's token now unlocks the catalogue READS of exactly that store, uncached; everyone else is still refused.
 * Built Worker + D1 + the StoreDO, over HTTP (constitution 24).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { bootstrapMerchant, call, type Merchant, type Res } from './merchant-fixture';

const TOKEN_HEADER = 'x-builder-preview-token';

async function mint(shop: Merchant, storeId = shop.storeId): Promise<Res> {
  return call(`/admin/stores/${storeId}/builder/pages/home/preview-token`, {
    method: 'POST',
    token: shop.token,
  });
}

/** A storefront SSR catalogue read: what HomePageBody sends (store id + host), plus the editor token when given. */
function read(path: string, shop: Merchant, token?: string, extra: Record<string, string> = {}) {
  return call(path, {
    headers: {
      'x-store-id': shop.storeId,
      'x-store-domain': `${shop.slug}.ebda.app`,
      ...(token ? { [TOKEN_HEADER]: token } : {}),
      ...extra,
    },
  });
}

const names = (r: Res, key: 'products' | 'categories'): string[] =>
  ((r.json?.data?.[key] ?? []) as Array<{ name: string }>).map(x => x.name);

describe('closed shop: the owner sees the real catalogue in the editor preview, shoppers see nothing', () => {
  let closed: Merchant; // never opened
  let other: Merchant; // another merchant, with its own (also closed) shop
  let ownerToken = '';
  let otherToken = '';

  beforeAll(async () => {
    closed = await bootstrapMerchant('closed-preview', { live: false, look: false });
    other = await bootstrapMerchant('other-preview', { live: false, look: false });
    const cat = await call(`/stores/${closed.storeId}/categories`, {
      method: 'POST',
      token: closed.token,
      body: { name: 'Rings', slug: 'rings' },
    });
    expect(cat.status, cat.text).toBeLessThan(300);
    const p = await call(`/stores/${closed.storeId}/products`, {
      method: 'POST',
      token: closed.token,
      // in the category: an empty category is hidden from shoppers everywhere (QA-B2)
      body: {
        name: 'Gold ring',
        price: 150000,
        status: 'active',
        inventory: 5,
        categories: [cat.json.data.category.id],
      },
    });
    expect(p.status, p.text).toBe(201);
    // Anonymous FIRST (the directory and the response caches see the refusal before the owner asks).
    const first = await read('/public/products?limit=8', closed);
    expect(first.status, first.text).toBeGreaterThanOrEqual(400);
    const m = await mint(closed);
    expect(m.status, m.text).toBe(200);
    ownerToken = m.json.data.token;
    const o = await mint(other);
    expect(o.status, o.text).toBe(200);
    otherToken = o.json.data.token;
  }, 180_000);

  it('the shop is really closed (status inactive)', async () => {
    const s = await call(`/stores/${closed.storeId}`, { token: closed.token });
    expect(s.status, s.text).toBe(200);
    expect(s.json?.data?.store?.status ?? s.json?.data?.status).toBe('inactive');
  });

  it('the owner preview shows the products and the categories, never shared-cacheable', async () => {
    const products = await read('/public/products?limit=8', closed, ownerToken);
    expect(products.status, products.text).toBe(200);
    expect(names(products, 'products')).toContain('Gold ring');
    expect(products.headers.get('cache-control')).toBe('private, no-store');
    expect(products.headers.get('x-edge-cache')).toBeNull();

    const cats = await read('/public/categories', closed, ownerToken);
    expect(cats.status, cats.text).toBe(200);
    expect(names(cats, 'categories'), cats.text).toContain('Rings');
    expect(cats.headers.get('cache-control')).toBe('private, no-store');

    // the host alone (the custom-domain path) works the same
    const byHost = await call('/public/products?limit=8', {
      headers: { 'x-store-domain': `${closed.slug}.ebda.app`, [TOKEN_HEADER]: ownerToken },
    });
    expect(byHost.status, byHost.text).toBe(200);
    expect(names(byHost, 'products')).toContain('Gold ring');
  });

  it('a shopper is still refused, also right after the owner read the same URL (nothing served from a cache)', async () => {
    for (let i = 0; i < 2; i++) {
      const p = await read('/public/products?limit=8', closed);
      expect(p.status, p.text).toBeGreaterThanOrEqual(400);
      expect(p.text).not.toContain('Gold ring');
      const c = await read('/public/categories', closed);
      expect(c.status, c.text).toBeGreaterThanOrEqual(400);
      expect(c.text).not.toContain('Rings');
    }
  });

  it("another store's owner is refused: a session alone, their own token, or minting for this store", async () => {
    // a signed-in merchant session is not a preview
    const session = await call('/public/products?limit=8', {
      token: other.token,
      headers: { 'x-store-id': closed.storeId, 'x-store-domain': `${closed.slug}.ebda.app` },
    });
    expect(session.status, session.text).toBeGreaterThanOrEqual(400);
    expect(session.text).not.toContain('Gold ring');
    // a valid token for ANOTHER store does not unlock this one
    const wrong = await read('/public/products?limit=8', closed, otherToken);
    expect(wrong.status, wrong.text).toBeGreaterThanOrEqual(400);
    expect(wrong.text).not.toContain('Gold ring');
    // and they cannot mint one for this store
    const steal = await mint(other, closed.storeId);
    expect(steal.status, steal.text).toBe(403);
  });

  it('the token only opens the store it was minted for: id and host must both name it', async () => {
    const mixed = await call('/public/products?limit=8', {
      headers: {
        'x-store-id': other.storeId,
        'x-store-domain': `${closed.slug}.ebda.app`,
        [TOKEN_HEADER]: ownerToken,
      },
    });
    expect(mixed.status, mixed.text).toBeGreaterThanOrEqual(400);
    expect(mixed.text).not.toContain('Gold ring');
  });

  it('a forged token is refused', async () => {
    const forged = await read('/public/products?limit=8', closed, 'A'.repeat(32));
    expect(forged.status, forged.text).toBeGreaterThanOrEqual(400);
    expect(forged.text).not.toContain('Gold ring');
  });

  it('the token never opens the closed shop for writes (cart / order)', async () => {
    const products = await read('/public/products?limit=8', closed, ownerToken);
    const productId = products.json.data.products[0].id as string;
    const cart = await call('/public/cart/items', {
      method: 'POST',
      body: { productId, quantity: 1 },
      headers: {
        'x-store-id': closed.storeId,
        'x-session-id': `sess-${crypto.randomUUID()}`,
        [TOKEN_HEADER]: ownerToken,
      },
    });
    expect(cart.status, cart.text).toBeGreaterThanOrEqual(400);
  });
});
