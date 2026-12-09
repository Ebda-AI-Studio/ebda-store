/**
 * A product WITHOUT sizes saved from the page: its stock is written only while it still is the number the merchant saw
 * (`setStockChecked`, called by `ProductService.update` before anything else is written). Durable Object path: the op's
 * conflict list becomes 409 STOCK_CHANGED with the live number. Postgres path: one conditional update.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  stock: null as null | { bulkSetInventory: ReturnType<typeof vi.fn> },
  updateMany: vi.fn(),
  findFirst: vi.fn(),
  history: vi.fn(),
}));

vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeStock: async () => h.stock,
  storeWriter: async () => ({ product: { updateMany: h.updateMany, findFirst: h.findFirst } }),
  storeDb: async () => ({}),
  storeMoney: async () => ({}),
  storeRepo: async () => ({}),
}));
vi.mock('@ebda/database', () => ({
  prisma: { inventoryHistory: { createMany: h.history } },
  Prisma: {},
  SlugEntityType: {},
  OrderStatus: {},
  ambientScope: () => ({ userId: 'u1' }),
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { ProductService } from '../../apps/api/src/services/product.service';

const check = (value: number, expected: number) =>
  (
    ProductService as unknown as {
      setStockChecked: (s: string, p: string, v: number, e: number) => Promise<void>;
    }
  ).setStockChecked('s1', 'p1', value, expected);

beforeEach(() => {
  vi.clearAllMocks();
  h.stock = null;
});

describe('product stock saved as a checked change', () => {
  it('Durable Object: the op gets `expected`; a conflict is 409 STOCK_CHANGED with the live number', async () => {
    h.stock = {
      bulkSetInventory: vi
        .fn()
        .mockResolvedValue({ updated: 0, conflicts: [{ productId: 'p1', current: 6 }] }),
    };
    await expect(check(5, 8)).rejects.toMatchObject({
      statusCode: 409,
      code: 'STOCK_CHANGED',
      details: { current: 6 },
    });
    expect(h.stock.bulkSetInventory).toHaveBeenCalledWith({
      productIds: ['p1'],
      mode: 'set',
      value: 5,
      expected: 8,
    });
  });

  it('Durable Object: no conflict means written', async () => {
    h.stock = { bulkSetInventory: vi.fn().mockResolvedValue({ updated: 1, conflicts: [] }) };
    await expect(check(5, 8)).resolves.toBeUndefined();
  });

  it('Postgres: one conditional update on the seen number, then the movement row', async () => {
    h.updateMany.mockResolvedValue({ count: 1 });
    await check(5, 8);
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', storeId: 's1', inventory: 8 },
      data: { inventory: 5 },
    });
    expect(h.history).toHaveBeenCalledTimes(1);
  });

  it('Postgres: stock moved meanwhile is 409 with the live number; already at the typed number is a success without a row', async () => {
    h.updateMany.mockResolvedValue({ count: 0 });
    h.findFirst.mockResolvedValue({ inventory: 6 });
    await expect(check(5, 8)).rejects.toMatchObject({ statusCode: 409, details: { current: 6 } });
    h.findFirst.mockResolvedValue({ inventory: 5 });
    await expect(check(5, 8)).resolves.toBeUndefined();
    expect(h.history).not.toHaveBeenCalled();
  });
});
