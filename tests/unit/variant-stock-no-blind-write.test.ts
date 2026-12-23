/**
 * A size's stock written from the product page is a COMPARE against the number the merchant saw, never a blind total and never
 * an added difference: it is written only if the live stock still is that number; if it already is the typed number (the same
 * save twice) it is a success without a second write; anything else is 409 STOCK_CHANGED with the live number. Postgres side:
 * compare and write are one conditional update. Without `expectedInventory` the old absolute write is unchanged (other callers).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  historyCreate: vi.fn(),
}));

vi.mock('@ebda/database', () => ({
  prisma: {
    productVariant: { findFirst: h.findFirst, update: h.update, updateMany: h.updateMany },
    inventoryHistory: { create: h.historyCreate },
    product: { updateMany: vi.fn() }, // the edit moves the product's time (mark-product-edited.ts)
  },
  Prisma: {},
  ambientScope: () => ({ userId: 'u1' }),
}));
vi.mock('@api/lib/public-cache', () => ({ invalidateStoreProductCaches: vi.fn() }));
vi.mock('@api/services/r2-cleanup.service', () => ({ deleteR2ObjectIfOrphan: vi.fn() }));
vi.mock('@api/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { VariantService } from '@api/services/variant.service';

const variant = (inventory: number) => ({
  id: 'v1',
  isActive: true,
  inventory,
  imageUrl: null,
  price: 5000,
  pricingMode: 'fixed',
  product: { status: 'draft', price: 5000, pricingMode: 'fixed' },
});

describe('VariantService.updateVariant stock is a compare, not a blind total', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.historyCreate.mockResolvedValue({});
    h.update.mockResolvedValue({ id: 'v1' });
  });

  it('live stock = the seen number: the typed number is written by ONE conditional update, history from that write', async () => {
    h.findFirst.mockResolvedValue(variant(10));
    h.updateMany.mockResolvedValue({ count: 1 });
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 15, expectedInventory: 10 });
    expect(h.updateMany).toHaveBeenCalledWith({
      // scoped by product AND store as well, never by the size id alone
      where: { id: 'v1', productId: 'p1', product: { storeId: 's1' }, inventory: 10 },
      data: { inventory: 15 },
    });
    expect('inventory' in h.update.mock.calls[0][0].data).toBe(false);
    expect(h.historyCreate).toHaveBeenCalledTimes(1);
    expect(h.historyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        quantity: 5,
        previousStock: 10,
        newStock: 15,
        reference: 'v1',
      }),
    });
  });

  it('a sale between load and save (live differs): 409 STOCK_CHANGED with the live number, nothing written', async () => {
    h.findFirst.mockResolvedValue(variant(8));
    h.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 15, expectedInventory: 10 })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'STOCK_CHANGED',
      details: { current: 8 },
    });
    // the look at the live stock is scoped the same way
    expect(h.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'v1', productId: 'p1', product: { storeId: 's1' } },
      select: { inventory: true },
    });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.historyCreate).not.toHaveBeenCalled();
  });

  it('the same save twice: the second finds live = typed, succeeds, no second history row', async () => {
    h.findFirst.mockResolvedValue(variant(15));
    h.updateMany.mockResolvedValue({ count: 0 });
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 15, expectedInventory: 10 });
    expect(h.historyCreate).not.toHaveBeenCalled();
  });

  it('an unchanged stock is neither compared nor written, but the price still saves', async () => {
    h.findFirst.mockResolvedValue(variant(8));
    await VariantService.updateVariant('s1', 'p1', 'v1', {
      price: 6000,
      inventory: 10,
      expectedInventory: 10,
    });
    const data = h.update.mock.calls[0][0].data;
    expect(data.price).toBe(6000);
    expect('inventory' in data).toBe(false);
    expect(h.updateMany).not.toHaveBeenCalled();
    expect(h.historyCreate).not.toHaveBeenCalled();
  });

  it('without expectedInventory the absolute write is as before, with a movement row', async () => {
    h.findFirst.mockResolvedValue(variant(8));
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 5 });
    expect(h.update.mock.calls[0][0].data.inventory).toBe(5);
    expect(h.updateMany).not.toHaveBeenCalled();
    expect(h.historyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ quantity: -3, previousStock: 8, newStock: 5 }),
    });
  });
});
