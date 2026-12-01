import { describe, it, expect, vi, beforeEach } from 'vitest';

// The admin's 8 s "Undo" after deleting a product calls ProductService.restore. It must only revive a SOFT-DELETED
// product of THIS store, re-check the plan ceiling, and clear the caches + search index the delete touched.

const m = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  assertWithinLimit: vi.fn(),
  reindex: vi.fn(),
  send: vi.fn(),
  invalidate: vi.fn(),
  barcodeAvail: vi.fn(),
}));

vi.mock('../redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), deleteByPattern: vi.fn() },
}));
vi.mock('@ebda/database', () => ({
  prisma: {},
  Prisma: {},
  ProductStatus: {},
  OrderStatus: {},
  withMoneyTx: vi.fn(),
}));
vi.mock('../r2-cleanup.service', () => ({ cleanupRemovedImages: vi.fn() }));
vi.mock('../ai-autofill.service', () => ({
  stampHumanEdits: vi.fn(),
  enqueueRecommendationsSweepForNewProduct: vi.fn(),
}));
vi.mock('../../lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('../../lib/repo-factory', () => ({
  storeWriter: async () => ({ product: { findFirst: m.findFirst, update: m.update } }),
  storeDb: vi.fn(),
  storeRepo: vi.fn(),
  storeStock: vi.fn(),
}));
vi.mock('../barcode.service', () => ({
  assertBarcodeAvailable: m.barcodeAvail,
  ensureBarcode: vi.fn(),
  parseBarcodeOrThrow: vi.fn(),
}));
vi.mock('../plan-limit.service', () => ({ assertWithinLimit: m.assertWithinLimit }));
vi.mock('../../lib/search/reindex', () => ({ requestStoreReindex: m.reindex }));
vi.mock('../../lib/inngest/send-after-commit', () => ({ sendEventAfterCommit: m.send }));
vi.mock('../../lib/public-cache', () => ({
  invalidateStoreProductCaches: m.invalidate,
}));

import { ProductService } from '../product.service';
import { AppError } from '../../middleware/error-handler';

describe('ProductService.restore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.findFirst.mockResolvedValue({ id: 'p1', name: 'Medjool', sku: null, barcode: null });
    m.barcodeAvail.mockResolvedValue(undefined);
    m.assertWithinLimit.mockResolvedValue(undefined);
    m.update.mockResolvedValue({});
  });

  it('clears deletedAt on a soft-deleted product of this store, then reindexes and emits product.upserted', async () => {
    await expect(ProductService.restore('s1', 'p1')).resolves.toEqual({ name: 'Medjool' });
    expect(m.findFirst).toHaveBeenCalledWith({
      where: { id: 'p1', storeId: 's1', deletedAt: { not: null } },
      select: { id: true, name: true, sku: true, barcode: true },
    });
    expect(m.assertWithinLimit).toHaveBeenCalledWith('s1', 'maxProducts');
    expect(m.update).toHaveBeenCalledWith({
      where: { id: 'p1', storeId: 's1' },
      data: { deletedAt: null },
    });
    expect(m.reindex).toHaveBeenCalledWith('s1', 'product-restore');
    expect(m.send.mock.calls[0][1].name).toBe('product.upserted');
  });

  it('404s on a product that is not deleted (or belongs to another store) and writes nothing', async () => {
    m.findFirst.mockResolvedValue(null);
    await expect(ProductService.restore('s1', 'p1')).rejects.toMatchObject({ statusCode: 404 });
    expect(m.update).not.toHaveBeenCalled();
  });

  it('refuses when the plan ceiling is reached and writes nothing', async () => {
    m.assertWithinLimit.mockRejectedValue(new Error('PLAN_LIMIT'));
    await expect(ProductService.restore('s1', 'p1')).rejects.toThrow('PLAN_LIMIT');
    expect(m.update).not.toHaveBeenCalled();
  });

  // SKU and barcode uniques are PARTIAL (WHERE deleted_at IS NULL): a merchant can reuse them after the delete.
  it('409 SKU_TAKEN when a live product now uses the same SKU, with Arabic + English copy, and writes nothing', async () => {
    m.findFirst
      .mockResolvedValueOnce({ id: 'p1', name: 'Medjool', sku: 'MJ-1', barcode: null })
      .mockResolvedValueOnce({ id: 'other-live' }); // the live holder of MJ-1
    const err = await ProductService.restore('s1', 'p1').catch(e => e);
    expect(err).toMatchObject({ statusCode: 409, code: 'SKU_TAKEN' });
    expect(err.details.messageAr).toContain('MJ-1');
    expect(err.details.messageEn).toContain('MJ-1');
    expect(m.findFirst).toHaveBeenLastCalledWith({
      where: { storeId: 's1', sku: 'MJ-1', deletedAt: null },
      select: { id: true },
    });
    expect(m.update).not.toHaveBeenCalled();
  });

  it('restores when the SKU is free (nobody live holds it)', async () => {
    m.findFirst
      .mockResolvedValueOnce({ id: 'p1', name: 'Medjool', sku: 'MJ-1', barcode: null })
      .mockResolvedValueOnce(null);
    await ProductService.restore('s1', 'p1');
    expect(m.update).toHaveBeenCalledTimes(1);
  });

  it('409 BARCODE_TAKEN when another live item holds the barcode, and writes nothing', async () => {
    m.findFirst.mockResolvedValueOnce({
      id: 'p1',
      name: 'Medjool',
      sku: null,
      barcode: '2000000000015',
    });
    m.barcodeAvail.mockRejectedValue(
      Object.assign(new AppError(409, 'BARCODE_IN_USE', 'in use'), {})
    );
    const err = await ProductService.restore('s1', 'p1').catch(e => e);
    expect(m.barcodeAvail).toHaveBeenCalledWith('s1', '2000000000015', { productId: 'p1' });
    expect(err).toMatchObject({ statusCode: 409, code: 'BARCODE_TAKEN' });
    expect(err.details.messageAr).toContain('2000000000015');
    expect(m.update).not.toHaveBeenCalled();
  });
});
