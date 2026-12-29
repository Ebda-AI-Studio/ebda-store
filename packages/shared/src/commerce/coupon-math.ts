/**
 * Pure targeting/discount math shared by coupons (code-based) and promotions
 * (automatic), by apps/api and the Durable Object twins (single source, Ruling PRICE-1). No DB access: callers
 * pass a fully-resolved context so this stays trivially testable and safe to run in the order transaction.
 */
export interface CartItemForTargeting {
  productId: string;
  categoryIds: string[];
  quantity: number;
  lineTotal: number; // piastres
}

export interface TargetingCtx {
  customerGroupId: string | null;
  isFirstOrder: boolean;
  cartItems: CartItemForTargeting[];
}

export interface Targeting {
  customerGroupId: string | null;
  firstOrderOnly: boolean;
  minOrderAmount: number | null;
  minQuantity: number | null;
  scopeProductIds: string[];
  scopeCategoryIds: string[];
}

export interface TargetingResult {
  eligible: boolean;
  matchingSubtotal: number;
  matchingQty: number;
}

export function inScope(
  item: Pick<CartItemForTargeting, 'productId' | 'categoryIds'>,
  t: Pick<Targeting, 'scopeProductIds' | 'scopeCategoryIds'>
): boolean {
  // Union semantics: an item is in scope if it matches the product scope OR the
  // category scope ("these specific products, plus everything in these
  // categories"). Only ever called when at least one facet is set (see the
  // `scoped` guard in matchesTargeting), so a single-facet scope reduces to
  // that one facet — the other's `.includes`/`.some` over an empty list is
  // simply false and doesn't veto the match.
  const productMatch = t.scopeProductIds.includes(item.productId);
  const categoryMatch = item.categoryIds.some(c => t.scopeCategoryIds.includes(c));
  return productMatch || categoryMatch;
}

export function matchesTargeting(t: Targeting, ctx: TargetingCtx): TargetingResult {
  const miss: TargetingResult = { eligible: false, matchingSubtotal: 0, matchingQty: 0 };

  if (t.customerGroupId && t.customerGroupId !== ctx.customerGroupId) return miss;
  if (t.firstOrderOnly && !ctx.isFirstOrder) return miss;

  const scoped = t.scopeProductIds.length > 0 || t.scopeCategoryIds.length > 0;
  const matching = scoped ? ctx.cartItems.filter(i => inScope(i, t)) : ctx.cartItems;

  const matchingSubtotal = matching.reduce((s, i) => s + i.lineTotal, 0);
  const matchingQty = matching.reduce((s, i) => s + i.quantity, 0);

  if (scoped && matchingSubtotal <= 0) return miss;
  if (t.minOrderAmount != null && matchingSubtotal < t.minOrderAmount) return miss;
  if (t.minQuantity != null && matchingQty < t.minQuantity) return miss;

  return { eligible: true, matchingSubtotal, matchingQty };
}

/**
 * ONE discount formula for every pricing entry point (Ruling PRICE-1): coupon checkout, the cart quote, admin order
 * create, the promotions preview, and the Durable Object twins all call this function. A result is always a whole
 * number of piastres in [0, base]: a negative or non-finite stored value yields 0 (never a surcharge), and a percentage
 * or fixed value above the goods is capped at the goods.
 */
export function computeDiscount(
  type: 'percentage' | 'fixed' | 'free_shipping',
  value: number,
  maxDiscount: number | null,
  base: number
): number {
  if (!Number.isFinite(value) || !Number.isFinite(base) || value <= 0 || base <= 0) return 0;
  if (type === 'percentage') {
    const d = Math.min(base, Math.round((base * value) / 100)); // never more than the goods (a legacy value above 100)
    // A cap of 0 (or less) is "no cap", exactly as the admin form says for a blank field (QA-COUPON-1).
    return maxDiscount != null && maxDiscount > 0 && d > maxDiscount ? maxDiscount : d;
  }
  if (type === 'fixed') return Math.min(value, base);
  return 0; // free_shipping is handled on the shipping line, not here
}

export interface CouponDiscountInput extends Targeting {
  type: 'percentage' | 'fixed' | 'free_shipping';
  value: number;
  maxDiscount: number | null;
}

/** Automatic promotions alone may opt into BOGO; omitted flags preserve existing rows/coupons. */
interface PromotionDiscountInput extends CouponDiscountInput {
  buyOneGetOneFree?: boolean;
  /** BOGO pairing: false (the default) pairs units of the SAME product only; true lets any eligible products pair. */
  buyOneGetOneMixProducts?: boolean;
}

/** One cart line, priced: what the pairing maths needs (unit price in minor units, never a line total). */
export interface BogoUnit {
  productId: string;
  unitMinor: number;
  quantity: number;
}

/**
 * How many units of each item a buy-one-get-one offer gives away: index-aligned with `items`. With `mix` false the
 * pairs are within one product (the default); with true the whole eligible pool pairs together. Cheapest first inside
 * each group, the earlier item first on a tie, so the same cart always frees the same units. Pure: the caller has
 * validated every quantity and price as a safe integer.
 */
export function bogoFreeUnits(items: ReadonlyArray<BogoUnit>, mix: boolean): number[] {
  const free = items.map(() => 0);
  const groups = new Map<string, number[]>();
  items.forEach((item, index) => {
    const key = mix ? '' : item.productId;
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  });
  for (const group of groups.values()) {
    const quantity = group.reduce((sum, i) => sum + items[i].quantity, 0);
    let left = Math.floor(quantity / 2);
    group.sort((a, b) => items[a].unitMinor - items[b].unitMinor || a - b);
    for (const index of group) {
      if (left === 0) break;
      const take = Math.min(left, items[index].quantity);
      free[index] = take;
      left -= take;
    }
  }
  return free;
}

/** The money a buy-one-get-one offer gives away on these items: the sum of the freed units at their own prices. */
export function bogoValue(items: ReadonlyArray<BogoUnit>, mix: boolean): number {
  return bogoFreeUnits(items, mix).reduce(
    (sum, free, index) => sum + free * items[index].unitMinor,
    0
  );
}

/** A promotion's price for a cart. `freeQuantities` is set for BOGO only, one entry per `ctx.cartItems`. */
export interface PromotionDiscountResult {
  eligible: boolean;
  discount: number;
  freeQuantities?: number[];
}

/**
 * Price an automatic promotion with the same targeting gates as coupons. BOGO is ONE PRODUCT AT A TIME (owner
 * decision 2026-12-29): within each eligible product, the cheapest floor(its quantity / 2) units are free, so a
 * hoodie and a cap in one cart give nothing, and four of the same product give the cheapest two free. Two lines of
 * the same product pair with each other, which is what two variants of one product are - the cart snapshot carries
 * no variant id, so a variant cannot be told apart here.
 *
 * It sorts price bands (one per cart line) inside each product, never allocating or iterating once per unit. All
 * BOGO money, unit prices and counts must be safe integers; malformed rows fail closed without changing ordinary
 * promotion/coupon maths. Callers provide their existing base-priced loose lines only.
 *
 * `freeQuantities` is how many units of each cart line were given away, index-aligned with `ctx.cartItems`, so the
 * order can record which units cost nothing (a return must refund a free unit nothing and a paid one in full).
 */
export function promotionCartDiscount(
  promotion: PromotionDiscountInput,
  ctx: TargetingCtx
): PromotionDiscountResult {
  if (promotion.buyOneGetOneFree !== true) return couponCartDiscount(promotion, ctx);
  const r = matchesTargeting(promotion, ctx);
  if (!r.eligible) return { eligible: false, discount: 0, freeQuantities: [] };
  const freeQuantities = ctx.cartItems.map(() => 0);
  const none: PromotionDiscountResult = { eligible: true, discount: 0, freeQuantities };
  // Rollout-safe representation: old code sees a fixed zero discount, never free goods.
  if (promotion.type !== 'fixed' || promotion.value !== 0 || promotion.maxDiscount !== null)
    return none;
  const scoped = promotion.scopeProductIds.length > 0 || promotion.scopeCategoryIds.length > 0;
  const mix = promotion.buyOneGetOneMixProducts === true;
  // One entry per ELIGIBLE cart line, with its position kept so the freed units can be written back to that line.
  const eligible: Array<{ index: number; unit: BogoUnit }> = [];
  let subtotal = 0;
  for (let index = 0; index < ctx.cartItems.length; index++) {
    const item = ctx.cartItems[index];
    if (scoped && !inScope(item, promotion)) continue;
    if (
      !Number.isSafeInteger(item.quantity) ||
      item.quantity <= 0 ||
      !Number.isSafeInteger(item.lineTotal) ||
      item.lineTotal < 0 ||
      item.lineTotal % item.quantity !== 0
    )
      return none;
    subtotal += item.lineTotal;
    if (!Number.isSafeInteger(subtotal)) return none;
    eligible.push({
      index,
      unit: {
        productId: item.productId,
        unitMinor: item.lineTotal / item.quantity,
        quantity: item.quantity,
      },
    });
  }
  const freed = bogoFreeUnits(
    eligible.map(e => e.unit),
    mix
  );
  let discount = 0;
  freed.forEach((free, i) => {
    if (free === 0) return;
    freeQuantities[eligible[i].index] = free;
    discount += free * eligible[i].unit.unitMinor;
  });
  if (!Number.isSafeInteger(discount)) return none;
  return { eligible: true, discount: Math.min(discount, subtotal), freeQuantities };
}

/**
 * The coupon discount for a resolved cart, for EVERY entry point (checkout, quote, admin order create, DO twins).
 *
 * Rules enforced (default): targeting is evaluated and the discount is computed over the matching subtotal only.
 * Rules overridden (Ruling M-OVR-1, admin order create): the eligibility gates are ignored; a scoped coupon still
 * discounts only its in-scope lines when the order has any, otherwise the whole `overrideBase` (the scope rule is
 * the one being overridden). `free_shipping` always returns 0: its benefit is the shipping line.
 */
export function couponCartDiscount(
  coupon: CouponDiscountInput,
  ctx: TargetingCtx,
  opts: { override?: boolean; overrideBase?: number } = {}
): { eligible: boolean; discount: number } {
  if (!opts.override) {
    const r = matchesTargeting(coupon, ctx);
    if (!r.eligible) return { eligible: false, discount: 0 };
    return {
      eligible: true,
      discount: computeDiscount(coupon.type, coupon.value, coupon.maxDiscount, r.matchingSubtotal),
    };
  }
  const scopeOnly = matchesTargeting(
    {
      customerGroupId: null,
      firstOrderOnly: false,
      minOrderAmount: null,
      minQuantity: null,
      scopeProductIds: coupon.scopeProductIds,
      scopeCategoryIds: coupon.scopeCategoryIds,
    },
    ctx
  );
  const base = scopeOnly.eligible ? scopeOnly.matchingSubtotal : (opts.overrideBase ?? 0);
  return {
    eligible: true,
    discount: computeDiscount(coupon.type, coupon.value, coupon.maxDiscount, base),
  };
}
