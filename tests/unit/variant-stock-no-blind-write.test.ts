/**
 * A size's stock written from the product page is a CHANGE against the number the merchant saw, never a blind total: a sale
 * that happened between load and save stays counted, and every change is a movement row. Without `expectedInventory` the old
 * absolute write is unchanged (other callers).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  historyCreate: vi.fn(),
}));

vi.mock('@ebda/database', () => ({
  prisma: {
    productVariant: { findFirst: h.findFirst, update: h.update },
    inventoryHistory: { create: h.historyCreate },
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

describe('VariantService.updateVariant stock is a change, not a blind total', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.historyCreate.mockResolvedValue({});
  });

  it('a sale between load and save stays counted: loaded 10, now 8, merchant sets 12 -> +2 applied, 10 left', async () => {
    h.findFirst.mockResolvedValue(variant(8));
    h.update.mockImplementation(async (a: { data: { inventory: unknown } }) => ({
      id: 'v1',
      inventory: 10,
      sent: a.data.inventory,
    }));
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 12, expectedInventory: 10 });
    const data = h.update.mock.calls[0][0].data;
    expect(data.inventory).toEqual({ increment: 2 });
    expect(h.historyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: 'p1',
        storeId: 's1',
        quantity: 2,
        previousStock: 8,
        newStock: 10,
        reference: 'v1',
      }),
    });
  });

  it('refuses a change that would go below zero because of a sale meanwhile (nothing written, says why)', async () => {
    h.findFirst.mockResolvedValue(variant(2));
    await expect(
      VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 0, expectedInventory: 10 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'STOCK_CHANGED' });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.historyCreate).not.toHaveBeenCalled();
  });

  it('an unchanged stock writes no stock and no movement row, but still saves the price', async () => {
    h.findFirst.mockResolvedValue(variant(8));
    h.update.mockResolvedValue({ id: 'v1' });
    await VariantService.updateVariant('s1', 'p1', 'v1', {
      price: 6000,
      inventory: 10,
      expectedInventory: 10,
    });
    const data = h.update.mock.calls[0][0].data;
    expect(data.price).toBe(6000);
    expect('inventory' in data).toBe(false);
    expect(h.historyCreate).not.toHaveBeenCalled();
  });

  it('without expectedInventory the absolute write is as before, and now leaves a movement row', async () => {
    h.findFirst.mockResolvedValue(variant(8));
    h.update.mockResolvedValue({ id: 'v1' });
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 5 });
    expect(h.update.mock.calls[0][0].data.inventory).toBe(5);
    expect(h.historyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ quantity: -3, previousStock: 8, newStock: 5 }),
    });
  });

  it('two people saving at once both count: each sends its own change, the stock adds up', async () => {
    // both loaded 10; A typed 12 (+2), B typed 15 (+5); the second one meets the first one's result (12)
    h.findFirst.mockResolvedValueOnce(variant(10)).mockResolvedValueOnce(variant(12));
    h.update.mockResolvedValue({ id: 'v1' });
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 12, expectedInventory: 10 });
    await VariantService.updateVariant('s1', 'p1', 'v1', { inventory: 15, expectedInventory: 10 });
    expect(h.update.mock.calls.map(c => c[0].data.inventory)).toEqual([
      { increment: 2 },
      { increment: 5 },
    ]);
    expect(h.historyCreate.mock.calls.map(c => c[0].data.newStock)).toEqual([12, 17]);
  });
});
