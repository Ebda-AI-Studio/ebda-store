import { beforeEach, describe, expect, it, vi } from 'vitest';

const { promotion } = vi.hoisted(() => ({
  promotion: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({ promotion })),
  storeWriter: vi.fn(async () => ({ promotion })),
}));
vi.mock('../../apps/api/src/lib/customer-group-scope', () => ({
  assertCustomerGroupInStore: vi.fn(),
}));
vi.mock('../../apps/api/src/services/product-search.service', () => ({ searchNameIds: vi.fn() }));

import { PromotionService } from '../../apps/api/src/services/promotion.service';
import { createSchema, updateSchema } from '../../apps/api/src/routes/promotion.routes';

const storeId = 'store-bogo';
const canonical = {
  name: 'Buy one, get one free',
  type: 'fixed' as const,
  value: 0,
  maxDiscount: null,
  buyOneGetOneFree: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  promotion.findFirst.mockResolvedValue({ id: 'promotion-1', storeId, ...canonical });
  promotion.create.mockImplementation(async ({ data }) => data);
  promotion.update.mockImplementation(async ({ data }) => data);
});

describe('BOGO promotion persistence and API boundary', () => {
  it('accepts a boolean flag while preserving the existing coupon types', () => {
    expect(createSchema.parse(canonical).buyOneGetOneFree).toBe(true);
    expect(updateSchema.parse({ buyOneGetOneFree: false }).buyOneGetOneFree).toBe(false);
    expect(createSchema.safeParse({ ...canonical, buyOneGetOneFree: 'true' }).success).toBe(false);
    expect(createSchema.safeParse({ ...canonical, type: 'buy_one_get_one_free' }).success).toBe(
      false
    );
    expect(createSchema.safeParse({ ...canonical, type: 'free_shipping' }).success).toBe(false);
  });
  it('persists canonical BOGO, retaining product/category eligibility', async () => {
    await PromotionService.create(storeId, {
      ...canonical,
      scopeProductIds: ['product-1'],
      scopeCategoryIds: ['category-1'],
    });
    expect(promotion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        storeId,
        buyOneGetOneFree: true,
        type: 'fixed',
        value: 0,
        maxDiscount: null,
        scopeProductIds: ['product-1'],
        scopeCategoryIds: ['category-1'],
      }),
    });
  });
  it('stores ordinary promotions with the flag false by default', async () => {
    await PromotionService.create(storeId, { name: 'Ordinary', type: 'percentage', value: 15 });
    expect(promotion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ buyOneGetOneFree: false, type: 'percentage', value: 15 }),
    });
  });
  it.each([
    { type: 'percentage' as const },
    { value: 1 },
    { maxDiscount: 0 },
    { maxDiscount: 100 },
  ])('refuses noncanonical BOGO create %j', async patch => {
    await expect(
      PromotionService.create(storeId, { ...canonical, ...patch })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_VALUE' });
    expect(promotion.create).not.toHaveBeenCalled();
  });
  it('normalises omitted BOGO cap to null', async () => {
    const { maxDiscount: _cap, ...data } = canonical;
    await PromotionService.create(storeId, data);
    expect(promotion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ maxDiscount: null }),
    });
  });
  it.each([{ type: 'percentage' as const }, { value: 2 }, { maxDiscount: 20 }])(
    'validates BOGO updates against merged state %j',
    async patch => {
      await expect(PromotionService.update(storeId, 'promotion-1', patch)).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(promotion.update).not.toHaveBeenCalled();
    }
  );
  it('preserves canonical state on a name-only BOGO edit', async () => {
    await PromotionService.update(storeId, 'promotion-1', { name: 'New name' });
    expect(promotion.update).toHaveBeenCalledWith({
      where: { id: 'promotion-1', storeId },
      data: expect.objectContaining({ name: 'New name' }),
    });
  });
  it('requires a complete canonical conversion when enabling BOGO', async () => {
    promotion.findFirst.mockResolvedValue({
      id: 'promotion-1',
      storeId,
      type: 'percentage',
      value: 10,
      maxDiscount: 500,
      buyOneGetOneFree: false,
    });
    await expect(
      PromotionService.update(storeId, 'promotion-1', { buyOneGetOneFree: true })
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      PromotionService.update(storeId, 'promotion-1', {
        buyOneGetOneFree: true,
        type: 'fixed',
        value: 0,
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    await PromotionService.update(storeId, 'promotion-1', canonical);
    expect(promotion.update).toHaveBeenCalledWith({
      where: { id: 'promotion-1', storeId },
      data: expect.objectContaining(canonical),
    });
  });
  it('requires explicit ordinary values when disabling BOGO', async () => {
    await expect(
      PromotionService.update(storeId, 'promotion-1', { buyOneGetOneFree: false })
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      PromotionService.update(storeId, 'promotion-1', {
        buyOneGetOneFree: false,
        type: 'percentage',
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    await PromotionService.update(storeId, 'promotion-1', {
      buyOneGetOneFree: false,
      type: 'percentage',
      value: 25,
    });
    expect(promotion.update).toHaveBeenCalledWith({
      where: { id: 'promotion-1', storeId },
      data: expect.objectContaining({ buyOneGetOneFree: false, type: 'percentage', value: 25 }),
    });
  });
  it('still validates an ordinary percentage after disabling BOGO', async () => {
    await expect(
      PromotionService.update(storeId, 'promotion-1', {
        buyOneGetOneFree: false,
        type: 'percentage',
        value: 101,
      })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(promotion.update).not.toHaveBeenCalled();
  });
  it('refuses another tenant before any update', async () => {
    promotion.findFirst.mockResolvedValue(null);
    await expect(
      PromotionService.update('another-store', 'promotion-1', canonical)
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(promotion.update).not.toHaveBeenCalled();
  });
});
