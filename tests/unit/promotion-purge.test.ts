import { beforeEach, describe, expect, it, vi } from 'vitest';

const { purge, table } = vi.hoisted(() => ({
  purge: vi.fn(async () => undefined),
  table: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../apps/api/src/lib/public-cache.js', () => ({
  purgeStorefrontProductsNow: purge,
}));
vi.mock('../../apps/api/src/lib/customer-group-scope', () => ({
  assertCustomerGroupInStore: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/product-search.service', () => ({
  searchNameIds: vi.fn(async () => []),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({ promotion: table })),
  storeWriter: vi.fn(async () => ({ promotion: table })),
}));

const EXISTING = {
  id: 'promo-1',
  storeId: 'store-1',
  name: 'Buy one get one',
  nameAr: null,
  description: null,
  descriptionAr: null,
  type: 'percentage',
  value: 10,
  buyOneGetOneFree: false,
  buyOneGetOneMixProducts: false,
  maxDiscount: null,
  maxRedemptionsTotal: null,
  maxRedemptionsPerCustomer: null,
  priority: 0,
  isActive: true,
  startsAt: null,
  expiresAt: null,
  customerGroupId: null,
  firstOrderOnly: false,
  minOrderAmount: null,
  minQuantity: null,
  scopeProductIds: [],
  scopeCategoryIds: [],
};

const { PromotionService } = await import('../../apps/api/src/services/promotion.service');

/**
 * The storefront's listing cache has to be purged when an offer CHANGES and only then. The purge used to sit in
 * getById, which the admin detail view and the assistant's marketing.promotions read both go through, so every read
 * of a promotion threw away the storefront cache. These pin both directions.
 */
describe('promotion writes purge the storefront cache, reads do not', () => {
  beforeEach(() => {
    purge.mockClear();
    table.findFirst.mockResolvedValue(EXISTING);
    table.create.mockResolvedValue(EXISTING);
    table.update.mockResolvedValue(EXISTING);
    table.delete.mockResolvedValue(EXISTING);
  });

  it('a read does not purge', async () => {
    await PromotionService.getById('store-1', 'promo-1');
    expect(purge).not.toHaveBeenCalled();
  });

  it('a missing promotion does not purge either', async () => {
    table.findFirst.mockResolvedValueOnce(null);
    await expect(PromotionService.getById('store-1', 'nope')).rejects.toThrow(/not found/i);
    expect(purge).not.toHaveBeenCalled();
  });

  it('create purges the store it wrote to', async () => {
    await PromotionService.create('store-1', {
      name: 'Ten percent off',
      type: 'percentage',
      value: 10,
    });
    expect(purge).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith('store-1');
  });

  it('update purges once', async () => {
    await PromotionService.update('store-1', 'promo-1', { name: 'Renamed' });
    expect(purge).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith('store-1');
  });

  it('delete purges once', async () => {
    await PromotionService.delete('store-1', 'promo-1');
    expect(purge).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith('store-1');
  });

  it('toggleActive purges once', async () => {
    await PromotionService.toggleActive('store-1', 'promo-1');
    expect(purge).toHaveBeenCalledTimes(1);
    expect(purge).toHaveBeenCalledWith('store-1');
  });
});
