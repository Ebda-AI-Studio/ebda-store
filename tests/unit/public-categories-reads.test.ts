/**
 * The public category list is cached once, by its route (`public:categories:<store>` in KV). The service kept a second
 * copy under `categories:store:<store>`, which on Workers is a strongly consistent AuthState key: one read before the
 * database reads and one write after them on every fill, and writers that clear only the route's key could be answered
 * with the older copy.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ reads: [] as string[], cache: [] as string[] }));

vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    get: async (k: string) => (h.cache.push(`get ${k}`), null),
    set: async (k: string) => void h.cache.push(`set ${k}`),
    delete: async (k: string) => void h.cache.push(`delete ${k}`),
    getClient: () => null,
    isAvailable: () => false,
  },
}));
vi.mock('@ebda/database', async importActual => ({
  ...(await importActual<Record<string, unknown>>()),
  withStore: async (_s: string, fn: (tx: unknown) => unknown) =>
    fn({
      store: {
        findUnique: async () => (h.reads.push('store'), { bestSellersImage: null }),
      },
    }),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    category: { findMany: async () => (h.reads.push('category'), []) },
    product: { count: async () => (h.reads.push('product.count'), 0) },
  }),
  storeRepo: async () => ({ backend: 'do' }),
  storeStock: async () => null,
  storeWriter: async () => ({}),
}));

const { ProductService } = await import('../../apps/api/src/services/product.service');

describe('public category list reads', () => {
  it('reads the three things it shows and keeps no second copy', async () => {
    await expect(ProductService.getCategories('store-1')).resolves.toEqual([]);
    expect(h.reads.sort()).toEqual(['category', 'product.count', 'store']);
    expect(h.cache).toEqual([]);
  });
});
