/**
 * The queries behind the assistant's "most / least / oldest" lists: the order is the database's, over the whole store, before `take`.
 * The stock ranking runs the Durable Object path of InventoryService over stubbed rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  products: [] as Array<Record<string, unknown>>,
  productFind: vi.fn(),
  orderFind: vi.fn(),
  variantPrices: vi.fn(),
}));
vi.mock('@api/lib/repo-factory', () => {
  const db = {
    product: {
      findMany: async (args: unknown) => {
        m.productFind(args);
        return m.products;
      },
      count: async () => m.products.length,
    },
    productVariant: { groupBy: async () => [], findMany: m.variantPrices },
    order: {
      findMany: async (args: unknown) => {
        m.orderFind(args);
        return [];
      },
      count: async () => 0,
    },
  };
  return {
    storeDb: vi.fn(async () => db),
    storeRepo: vi.fn(async () => ({ backend: 'do', db })),
    storeStock: vi.fn(),
    storeWriter: vi.fn(),
    storeSmartLayer: vi.fn(),
  };
});
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined, cfWaitUntil: vi.fn() }));

import { InventoryService } from '@api/services/inventory.service';
import { OrderService } from '@api/services/order.service';
import { ProductService } from '@api/services/product.service';

beforeEach(() => {
  vi.clearAllMocks();
  m.products = [];
});

describe('ProductService.list', () => {
  it.each([
    ['price_desc', [{ price: 'desc' }, { id: 'asc' }]],
    ['price_asc', [{ price: 'asc' }, { id: 'asc' }]],
    [undefined, { createdAt: 'desc' }],
  ] as const)('sort %s', async (sort, orderBy) => {
    await ProductService.list('s', { priceSort: sort, limit: 10 });
    expect(m.productFind).toHaveBeenCalledWith(expect.objectContaining({ orderBy, take: 10 }));
  });

  it('a price order marks the products that have a variant at another price', async () => {
    m.products = [
      { id: 'same', price: 100, _count: { variants: 2 }, inventory: 0 },
      { id: 'other', price: 100, _count: { variants: 2 }, inventory: 0 },
    ];
    m.variantPrices.mockResolvedValue([
      { productId: 'same', price: '100.00' },
      { productId: 'other', price: '150.00' },
    ]);
    const marks = async (priceSort?: 'price_desc') =>
      (
        (await ProductService.list('s', { priceSort, limit: 10 })).products as Array<{
          otherVariantPrices?: boolean;
        }>
      ).map(p => p.otherVariantPrices === true);
    expect(await marks('price_desc')).toEqual([false, true]);
    // no price order, no extra read
    m.variantPrices.mockClear();
    expect(await marks()).toEqual([false, false]);
    expect(m.variantPrices).not.toHaveBeenCalled();
  });
});

describe('OrderService.list', () => {
  it.each([
    ['total_desc', [{ total: 'desc' }, { id: 'desc' }]],
    ['total_asc', [{ total: 'asc' }, { id: 'desc' }]],
    ['oldest', [{ createdAt: 'asc' }, { id: 'asc' }]],
    [undefined, [{ createdAt: 'desc' }, { id: 'desc' }]],
  ] as const)('sort %s', async (sort, orderBy) => {
    await OrderService.list('s', { sort, limit: 10 });
    expect(m.orderFind).toHaveBeenCalledWith(expect.objectContaining({ orderBy }));
  });
});

describe('InventoryService.listProducts: status and tracked-only', () => {
  const row = (id: string, inventory: number, extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    nameAr: null,
    sku: null,
    inventory,
    lowStockThreshold: 5,
    trackInventory: true,
    costPrice: null,
    status: 'active',
    variants: [],
    ...extra,
  });
  it('an untracked product never ranks as the least stock, and a status narrows the rows', async () => {
    m.products = [
      row('untracked', 0, { trackInventory: false }),
      row('draft', 1, { status: 'draft' }),
      row('few', 2),
      row('many', 50),
      row('variants', 0, { variants: [{ inventory: 3, costPrice: null, isActive: true }] }),
    ];
    const out = await InventoryService.listProducts('s', {
      sortBy: 'inventory',
      sortOrder: 'asc',
      trackedOnly: true,
      status: 'active',
    });
    expect(out.products.map(p => p.id)).toEqual(['few', 'variants', 'many']);
    expect(out.pagination.total).toBe(3);
  });
});
