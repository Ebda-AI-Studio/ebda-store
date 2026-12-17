import { couponEligible, type CouponQuoteLine } from '../../../lib/coupon-quote-basis';

/**
 * Display-only mirror of the API's `computeRedemption`
 * (apps/api/src/services/loyalty.service.ts), which is what OrderService.create
 * actually applies. Kept step-for-step identical so the checkout summary shows
 * the total the order will be charged at; `tests/unit/loyalty-estimate-parity.test.ts`
 * runs both over the same inputs and fails on any divergence.
 *
 * The earlier inline estimate assumed `maxRedeemPercentage: 100` because the
 * public loyalty info did not expose it, so under the default 50% cap a
 * customer redeeming a large balance saw a total lower than they paid (#181).
 */
export interface LoyaltyEstimateSettings {
  pointsValue: number;
  minRedeemPoints: number;
  maxRedeemPercentage: number;
}

/** Why this order takes no points at all, known BEFORE the shopper picks any. */
export type PointsBlock =
  /** every item is at a wholesale (group) or quantity price, and those take no points (Ruling B2B-M3) */
  | 'wholesale_prices'
  /** the balance is under the store's minimum */
  | 'balance_below_minimum'
  /** the goods that may take points are worth less than the store's minimum */
  | 'order_too_small';

interface PointsForOrder {
  /** Goods value the points may be taken off: the API's `loyaltyRedeemableSubtotal`. */
  redeemable: number;
  /** Most points this order can take from this balance (0 = blocked). */
  maxPoints: number;
  /** Some items (not all) are at a wholesale or quantity price and are left out. */
  partlyExcluded: boolean;
  block: PointsBlock | null;
}

/** What points can do for THIS cart, by the server's own rule, so the checkout never offers points the order will not take. */
export function pointsForOrder(
  settings: LoyaltyEstimateSettings,
  cart: { subtotal: number; items: ReadonlyArray<CouponQuoteLine>; primaryDiscount: number },
  availablePoints: number
): PointsForOrder {
  const excluded = cart.items
    .filter(i => !i.unavailable && !couponEligible(i))
    .reduce((sum, i) => sum + i.price * i.quantity, 0);
  const regular = Math.max(0, cart.subtotal - excluded);
  const redeemable = Math.max(0, regular - cart.primaryDiscount);
  const maxPoints = estimateLoyaltyRedemption(
    settings,
    availablePoints,
    redeemable,
    availablePoints
  ).pointsToSend;
  const block: PointsBlock | null =
    maxPoints > 0
      ? null
      : excluded > 0 && regular === 0
        ? 'wholesale_prices'
        : availablePoints < settings.minRedeemPoints
          ? 'balance_below_minimum'
          : 'order_too_small';
  return { redeemable, maxPoints, partlyExcluded: excluded > 0 && regular > 0, block };
}

export interface LoyaltyEstimate {
  /** Points to request from the server (0 = request no redemption). */
  pointsToSend: number;
  /** Discount the server will apply for that request, in piastres. */
  loyaltyDiscount: number;
}

export function estimateLoyaltyRedemption(
  settings: LoyaltyEstimateSettings,
  requestedPoints: number,
  redeemableSubtotalFils: number,
  availablePoints: number
): LoyaltyEstimate {
  const none: LoyaltyEstimate = { pointsToSend: 0, loyaltyDiscount: 0 };

  if (!Number.isFinite(requestedPoints) || requestedPoints <= 0) return none;
  if (redeemableSubtotalFils <= 0) return none;

  const pointsValue = Math.max(1, Math.floor(settings.pointsValue || 1));
  let points = Math.min(Math.floor(requestedPoints), Math.max(0, Math.floor(availablePoints)));
  if (points < settings.minRedeemPoints) return none;

  const pct = Math.min(100, Math.max(0, settings.maxRedeemPercentage ?? 100));
  const pctCapFils = Math.floor((redeemableSubtotalFils * pct) / 100);
  const maxDiscountFils = Math.min(redeemableSubtotalFils, pctCapFils);

  let discountFils = points * pointsValue;
  if (discountFils > maxDiscountFils) {
    points = Math.floor(maxDiscountFils / pointsValue);
    discountFils = points * pointsValue;
  }
  if (points < settings.minRedeemPoints || points <= 0 || discountFils <= 0) return none;

  return { pointsToSend: points, loyaltyDiscount: discountFils };
}
