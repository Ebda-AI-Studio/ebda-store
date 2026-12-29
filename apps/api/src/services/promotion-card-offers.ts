/**
 * Product-card offers for a listing page: ONE promotions query for the whole grid (a forty-product listing asks once,
 * not forty times).
 *
 * What the card says is the offer's NAME; the product page shows an AMOUNT for a discounting offer and shares the
 * card's wording only for a buy-one-get-one. Both go through the same `pickBestPromotion` the cart uses, fed a
 * one-unit cart for that product, so the card can never name an offer the cart would not honour. Nothing here is
 * money: the checkout recomputes the discount from the real cart.
 *
 * Two rules decide what can be a card badge:
 *  - ONLY a product- or category-scoped offer. An offer scoped to the whole shop belongs to the shop, not to a product,
 *    so it is never painted on a card (the PDP still names it).
 *  - A listing page knows nothing about the shopper: group membership is null and first-order status is false, so a
 *    group-targeted or first-order-only offer is never promised on a card (the same posture as the anonymous
 *    preview-browse route).
 */
import { storeDb } from '../lib/repo-factory';
import {
  loadActivePromotions,
  loadPromotionUsage,
  pickBestPromotion,
  type ActivePromotionRow,
} from './promotion-resolver';

/** The most product ids one listing page may ask about (the browse preview's own cart limit is 500 lines). */
export const CARD_OFFER_MAX_PRODUCTS = 120;

export interface CardOffer {
  name: string;
  nameAr: string | null;
  buyOneGetOneFree: boolean;
}

/** A promotion is a card badge only when the merchant scoped it to products or categories. */
// pq-allow(unused-export): imported by tests/unit/promotion-card-offers.test.ts, which pins the scoping rule.
export function isProductOffer(
  p: Pick<ActivePromotionRow, 'scopeProductIds' | 'scopeCategoryIds'>
): boolean {
  return p.scopeProductIds.length > 0 || p.scopeCategoryIds.length > 0;
}

export async function resolveCardOffers(
  storeId: string,
  productIds: readonly string[]
): Promise<Record<string, CardOffer>> {
  const ids = [...new Set(productIds)].slice(0, CARD_OFFER_MAX_PRODUCTS);
  if (ids.length === 0) return {};

  const db = await storeDb(storeId);
  // One products query (scope needs each product's categories), one promotions query.
  const products = await db.product.findMany({
    where: { id: { in: ids }, storeId },
    select: { id: true, price: true, categories: { select: { categoryId: true } } },
  });
  const promos = (await loadActivePromotions(storeId)).filter(isProductOffer);
  if (promos.length === 0 || products.length === 0) return {};

  // Redemption caps count across the store's live orders. A listing page carries no shopper identity, so a
  // per-customer cap cannot be counted for this visitor and the offer is not named on the card either - the same
  // fail-closed answer the anonymous product-page preview gives, which is what keeps the two surfaces agreeing.
  const usage = await loadPromotionUsage(storeId, promos);

  const offers: Record<string, CardOffer> = {};
  for (const product of products) {
    const best = pickBestPromotion(
      promos,
      {
        customerGroupId: null,
        isFirstOrder: false,
        cartItems: [
          {
            productId: product.id,
            categoryIds: product.categories.map(c => c.categoryId),
            quantity: 1,
            lineTotal: product.price,
          },
        ],
      },
      usage
    );
    if (!best) continue;
    offers[product.id] = {
      name: best.name,
      nameAr: best.nameAr,
      buyOneGetOneFree: best.buyOneGetOneFree,
    };
  }
  return offers;
}
