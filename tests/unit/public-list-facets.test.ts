/**
 * The home page's product strips show no filters, so their list must not read the store's product options.
 */
import { describe, it, expect, vi } from 'vitest';

let reads: string[] = [];
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeRepo: async () => ({ backend: 'd1' }),
  storeDb: async () =>
    new Proxy(
      {},
      {
        get: (_db, model) =>
          // `storeDb()` is awaited: the object itself must not look like a promise
          model === 'then'
            ? undefined
            : new Proxy(
                {},
                {
                  get: (_model, method) => async () => {
                    reads.push(`${String(model)}.${String(method)}`);
                    return method === 'count' ? 0 : [];
                  },
                }
              ),
      }
    ),
}));

// The ranked (meaning) search is its own read path in `listPublic`.
vi.mock('@api/lib/search/embedding-provider', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  semanticSearchEnabled: () => true,
}));
vi.mock('@api/services/product-search.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  rankedSearchWithMode: async () => ({ ids: ['p1'], degraded: false }),
}));
vi.mock('@api/lib/store-scoped-read', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readInStoreContext: async (_storeId: string, fn: () => unknown) => fn(),
}));

const { ProductService } = await import('@api/services/product.service');

async function readsOf(options: Parameters<typeof ProductService.listPublic>[1]) {
  reads = [];
  const list = await ProductService.listPublic('s1', options);
  expect(list.facets).toEqual([]);
  return reads.sort();
}

describe('the reads of one public product list', () => {
  it('a home strip reads no product options', async () => {
    expect(await readsOf({ featured: true, limit: 8, withoutFacets: true })).toEqual([
      'product.count',
      'product.findMany',
    ]);
  });
  it('a ranked search with no filter sidebar reads none either', async () => {
    const reads = await readsOf({ search: 'ring', limit: 8, withoutFacets: true });
    expect(reads).not.toContain('productOption.findMany');
  });
  it('every other list still reads them for the filters', async () => {
    expect(await readsOf({ featured: true, limit: 8 })).toEqual([
      'product.count',
      'product.findMany',
      'productOption.findMany',
    ]);
  });
});
