/**
 * A catalogue-import publish reads the answer of the bulk status change: a product held by an unconfirmed Shopify import is
 * refused by name and NOT counted as published; the rest go live.
 */
import { describe, it, expect, vi } from 'vitest';

const bulk = vi.fn(async (_s: string, ids: string[]) => ({
  updated: ids.length,
  failed: 0,
  errors: [],
}));
vi.mock('@api/services/bulk.service', () => ({
  BulkService: { bulkUpdateStatus: (...a: [string, string[], string]) => bulk(a[0], a[1]) },
  createVariantsForProductTx: vi.fn(),
}));
vi.mock('@api/lib/import-currency-hold', () => ({
  heldByImportCurrency: vi.fn(
    async (_s: string, ids: string[]) => new Set(ids.filter(i => i === 'p-held'))
  ),
}));
vi.mock('@api/lib/public-cache', () => ({
  invalidateStoreProductCaches: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    catalogImportJob: { findFirst: async () => ({ id: 'j', status: 'review' }) },
    catalogImportItem: {
      findMany: async () => [
        { id: 'i1', productId: 'p-ok', flags: [], acknowledged: [] },
        { id: 'i2', productId: 'p-held', flags: [], acknowledged: [] },
      ],
    },
    product: {
      findFirst: async () => ({
        status: 'draft',
        price: 100,
        name: 'X',
        nameAr: null,
        hasVariants: false,
        variants: [],
        images: [{ id: 'img' }],
      }),
    },
  }),
  storeMoney: vi.fn(),
  storeWriter: vi.fn(),
}));

const { publishItems } = await import('@api/services/catalog-import.service');

describe('catalogue import publish and the currency hold', () => {
  it('refuses the held product by item, publishes the other, counts only what went live', async () => {
    const r = await publishItems('s', 'j', ['i1', 'i2']);
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(bulk.mock.calls[0][1]).toEqual(['p-ok']);
    expect(r.published).toBe(1);
    expect(r.refused).toEqual([{ itemId: 'i2', code: 'IMPORT_PRICES_NOT_CONFIRMED' }]);
  });
});
