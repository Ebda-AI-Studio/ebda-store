/**
 * The listing page's card offers: what a card is allowed to name.
 *
 * A card badge is an OFFER ON THIS PRODUCT, so an unscoped (shop-wide) promotion is never one; a group-targeted or
 * first-order offer is never promised to a listing page that knows nothing about the shopper; and a category-scoped
 * buy-one-get-one still names itself at quantity 1, exactly as the PDP does (#1913), because the second unit is what
 * frees the first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ productFindMany: vi.fn(), promotionFindMany: vi.fn() }));

// The service runs for real; only the store's read client is faked (same posture as the other promotion tests).
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    product: { findMany: h.productFindMany },
    promotion: { findMany: h.promotionFindMany },
  }),
}));

import {
  CARD_OFFER_MAX_PRODUCTS,
  isProductOffer,
  resolveCardOffers,
} from '../../apps/api/src/services/promotion-card-offers';
import {
  pickBestPromotion,
  type ActivePromotionRow,
} from '../../apps/api/src/services/promotion-resolver';

const BOGO_NAME = 'Buy one get one free';
const BOGO_NAME_AR = 'اشتري واحد وخد واحد مجانًا';

function row(over: Partial<ActivePromotionRow> = {}): ActivePromotionRow {
  return {
    id: 'promo-1',
    storeId: 'store-1',
    name: BOGO_NAME,
    nameAr: BOGO_NAME_AR,
    description: null,
    descriptionAr: null,
    type: 'fixed',
    value: 0,
    buyOneGetOneFree: true,
    buyOneGetOneMixProducts: false,
    maxDiscount: null,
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
    maxRedemptionsTotal: null,
    maxRedemptionsPerCustomer: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  } as ActivePromotionRow;
}

/** The context resolveCardOffers builds for one product on a listing page: one unit, no shopper identity. */
function cardCtx(productId: string, categoryIds: string[] = [], price = 10_000) {
  return {
    customerGroupId: null,
    isFirstOrder: false,
    cartItems: [{ productId, categoryIds, quantity: 1, lineTotal: price }],
  };
}

describe('card offers', () => {
  it('an unscoped promotion is not a product offer', () => {
    expect(isProductOffer(row())).toBe(false);
  });

  it('product-scoped and category-scoped promotions are product offers', () => {
    expect(isProductOffer(row({ scopeProductIds: ['prod-1'] }))).toBe(true);
    expect(isProductOffer(row({ scopeCategoryIds: ['cat-1'] }))).toBe(true);
  });

  it('a category-scoped buy-one-get-one is named on a product in that category at quantity 1', () => {
    const promos = [row({ scopeCategoryIds: ['cat-1'] })].filter(isProductOffer);
    const best = pickBestPromotion(promos, cardCtx('prod-1', ['cat-1']));
    expect(best?.name).toBe(BOGO_NAME);
    expect(best?.nameAr).toBe(BOGO_NAME_AR);
    expect(best?.buyOneGetOneFree).toBe(true);
    // Nothing is promised as money: one unit frees nothing yet.
    expect(best?.discount).toBe(0);
  });

  it('the same offer is not named on a product outside its scope', () => {
    const promos = [row({ scopeCategoryIds: ['cat-1'] })].filter(isProductOffer);
    expect(pickBestPromotion(promos, cardCtx('prod-2', ['cat-2']))).toBeNull();
  });

  it('a product-scoped offer is named on that product only', () => {
    const promos = [row({ scopeProductIds: ['prod-1'] })].filter(isProductOffer);
    expect(pickBestPromotion(promos, cardCtx('prod-1'))?.name).toBe(BOGO_NAME);
    expect(pickBestPromotion(promos, cardCtx('prod-2'))).toBeNull();
  });

  it('a group-targeted offer is never promised on a card', () => {
    const promos = [row({ scopeProductIds: ['prod-1'], customerGroupId: 'group-vip' })].filter(
      isProductOffer
    );
    expect(pickBestPromotion(promos, cardCtx('prod-1'))).toBeNull();
  });

  it('a first-order-only offer is never promised on a card', () => {
    const promos = [row({ scopeProductIds: ['prod-1'], firstOrderOnly: true })].filter(
      isProductOffer
    );
    expect(pickBestPromotion(promos, cardCtx('prod-1'))).toBeNull();
  });
});

describe('resolveCardOffers', () => {
  beforeEach(() => {
    h.productFindMany.mockReset();
    h.promotionFindMany.mockReset();
  });

  it('queries nothing for an empty page', async () => {
    expect(await resolveCardOffers('store-1', [])).toEqual({});
    expect(h.productFindMany).not.toHaveBeenCalled();
    expect(h.promotionFindMany).not.toHaveBeenCalled();
  });

  it('asks about each product once and never past the route cap', async () => {
    h.productFindMany.mockResolvedValue([]);
    h.promotionFindMany.mockResolvedValue([]);
    const ids = Array.from({ length: 130 }, (_, i) => `p${i}`);

    await resolveCardOffers('store-1', [...ids, 'p0']);

    const where = h.productFindMany.mock.calls[0][0].where;
    expect(where.id.in).toHaveLength(CARD_OFFER_MAX_PRODUCTS);
    expect(new Set(where.id.in).size).toBe(CARD_OFFER_MAX_PRODUCTS);
    // One products query and one promotions query for the whole page.
    expect(h.productFindMany).toHaveBeenCalledTimes(1);
    expect(h.promotionFindMany).toHaveBeenCalledTimes(1);
  });

  it('names a scoped offer on a product in its category', async () => {
    h.productFindMany.mockResolvedValue([
      { id: 'p1', price: 5000, categories: [{ categoryId: 'c1' }] },
    ]);
    h.promotionFindMany.mockResolvedValue([row({ scopeCategoryIds: ['c1'] })]);

    expect(await resolveCardOffers('store-1', ['p1'])).toEqual({
      p1: { name: BOGO_NAME, nameAr: BOGO_NAME_AR, buyOneGetOneFree: true },
    });
  });

  it('leaves a product outside the scope without an offer', async () => {
    h.productFindMany.mockResolvedValue([
      { id: 'p1', price: 5000, categories: [{ categoryId: 'c9' }] },
    ]);
    h.promotionFindMany.mockResolvedValue([row({ scopeCategoryIds: ['c1'] })]);

    expect(await resolveCardOffers('store-1', ['p1'])).toEqual({});
  });

  it('never makes an unscoped promotion a card badge', async () => {
    h.productFindMany.mockResolvedValue([
      { id: 'p1', price: 5000, categories: [{ categoryId: 'c1' }] },
    ]);
    h.promotionFindMany.mockResolvedValue([row()]); // no scope: the shop's offer, not this product's

    expect(await resolveCardOffers('store-1', ['p1'])).toEqual({});
  });
});
