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
  it('every other list still reads them for the filters', async () => {
    expect(await readsOf({ featured: true, limit: 8 })).toEqual([
      'product.count',
      'product.findMany',
      'productOption.findMany',
    ]);
  });
});
