// `ProductService.listPublic({ sort: 'on_sale' })`, the storefront deals row, on the real store database. ON SALE = a product
// with no variants whose compare-at is above its price, or one with an ACTIVE variant whose own compare-at is above its own
// price. Biggest relative drop first, at most 12. Copied from tests/integration/on-sale-source.test.ts (row 1083).
import { beforeAll, describe, expect, it, vi } from 'vitest';

const invalidated: string[] = [];
vi.mock('../src/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  invalidateStoreProductCaches: vi.fn(async (storeId: string) => {
    invalidated.push(storeId);
  }),
}));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));

import { ProductService } from '../src/services/product.service';
import { inStore, liveStore, setUpPlatform, sql } from './do-store-harness';

const S = '6b000000-0000-4000-8000-000000000002';
const OTHER = '6b000000-0000-4000-8000-000000000003';

async function addProduct(
  store: string,
  id: string,
  price: number,
  compareAt: number | null,
  status: 'active' | 'draft' | 'archived' = 'active',
  deletedAt: string | null = null
) {
  await sql(
    store,
    `INSERT INTO products (id, store_id, name, slug, price, compare_at_price, inventory, status, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, 10, ?, ?)`,
    id,
    store,
    id,
    id,
    price,
    compareAt,
    status,
    deletedAt
  );
}
const addVariant = (
  productId: string,
  title: string,
  price: number,
  compareAt: number | null,
  active: 0 | 1
) =>
  sql(
    S,
    `INSERT INTO product_variants (id, product_id, title, price, compare_at_price, inventory, is_active)
     VALUES (?, ?, ?, ?, ?, 5, ?)`,
    `${productId}-${title}`,
    productId,
    title,
    price,
    compareAt,
    active
  );

const deals = async (options: Record<string, unknown> = {}, store = S) =>
  inStore(store, () => ProductService.listPublic(store, { sort: 'on_sale', ...options }));
const dealIds = async (options: Record<string, unknown> = {}, store = S) =>
  (await deals(options, store)).products.map(p => p.id);

beforeAll(async () => {
  await setUpPlatform();
  await liveStore(S);
  await liveStore(OTHER);

  await addProduct(S, 'full', 100000, null);
  await addProduct(S, 'equal', 100000, 100000);
  await addProduct(S, 'small', 90000, 100000); // 10%
  await addProduct(S, 'big', 50000, 100000); // 50%
  await addProduct(S, 'draft', 10000, 100000, 'draft');
  await addProduct(S, 'archived', 10000, 100000, 'archived');
  await addProduct(S, 'deleted', 10000, 100000, 'active', '2026-11-01T00:00:00.000Z');
  await addProduct(OTHER, 'foreign', 10000, 100000);
  // one real variant sale (20%) and one bigger sale on an inactive variant; the parent's own compare-at is stale
  await addProduct(S, 'var-sale', 100000, 500000);
  await addVariant('var-sale', 'S', 80000, 100000, 1);
  await addVariant('var-sale', 'M', 100000, null, 1);
  await addVariant('var-sale', 'XL', 10000, 100000, 0);
  // only the stale parent compare-at: not on sale
  await addProduct(S, 'var-stale', 100000, 500000);
  await addVariant('var-stale', 'S', 100000, null, 1);
  // every variant inactive: not on sale
  await addProduct(S, 'all-inactive', 100000, 500000);
  await addVariant('all-inactive', 'S', 10000, 100000, 0);
});

describe('the deals row on the store database', () => {
  it('holds exactly the products on sale, biggest relative drop first', async () => {
    expect(await dealIds({ limit: 12 })).toEqual(['big', 'var-sale', 'small']);
  });

  it('never shows draft, archived, deleted, equal, stale-parent, all-inactive or foreign products', async () => {
    const ids = await dealIds();
    for (const id of ['full', 'equal', 'draft', 'archived', 'deleted', 'var-stale', 'all-inactive'])
      expect(ids, id).not.toContain(id);
    expect(ids).not.toContain('foreign');
    expect(await dealIds({}, OTHER)).toEqual(['foreign']);
  });

  it('follows a price edit and drops the cached lists', async () => {
    invalidated.length = 0;
    await inStore(S, () => ProductService.update(S, 'small', { price: 100 } as never));
    expect(invalidated).toContain(S);
    expect((await dealIds({ limit: 12 }))[0]).toBe('small');
    // taking the compare-at away ends the sale
    await inStore(S, () => ProductService.update(S, 'small', { compareAtPrice: null } as never));
    expect(await dealIds({ limit: 12 })).not.toContain('small');
  });

  it('is capped at 12 and ignores paging beyond the first page', async () => {
    for (let i = 0; i < 14; i++) await addProduct(S, `bulk-${i}`, 40000 + i, 100000);
    const res = await deals({ limit: 100, page: 3 });
    expect(res.products).toHaveLength(12);
    expect(res.meta.limit).toBe(12);
  });

  it('a category gets its own top 12, ids narrow the row, and a cursor is ignored', async () => {
    await sql(
      S,
      `INSERT INTO categories (id, store_id, name, slug) VALUES ('cat', ?, 'Deals cat', 'deals-cat')`,
      S
    );
    // 13 smaller drops than the store-wide ones
    for (let i = 0; i < 13; i++) {
      await addProduct(S, `cat-${i}`, 96000 - i * 100, 100000);
      await sql(
        S,
        `INSERT INTO product_categories (product_id, category_id) VALUES (?, 'cat')`,
        `cat-${i}`
      );
    }
    const res = await deals({ category: 'deals-cat', limit: 12 });
    expect(res.products).toHaveLength(12);
    expect(res.products.every(p => p.id.startsWith('cat-'))).toBe(true);
    expect(res.products[0]!.id).toBe('cat-12');
    expect(res.facets).toEqual([]);
    expect(await dealIds({ category: 'no-such' })).toEqual([]);
    expect((await dealIds({ ids: ['full', 'big', 'cat-0'] })).sort()).toEqual(['big', 'cat-0']);
    const plain = await dealIds();
    const withCursor = await deals({ cursor: plain[0] });
    expect(withCursor.products.map(p => p.id)).toEqual(plain);
    expect(withCursor.meta.nextCursor).toBeUndefined();
  });
});
