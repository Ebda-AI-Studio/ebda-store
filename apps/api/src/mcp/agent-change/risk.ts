import type { AgentApprovalSettings } from './settings';

/**
 * Pure risk rules for an assistant's change. Facts in, reasons out; no I/O, so every rule is tested on and off.
 * A reason makes the change wait for the merchant's approval inside the dashboard. The reasons (never the numbers) are what the assistant is told.
 */
export type Reason =
  | 'price_drop'
  | 'price_zero'
  | 'derived_price'
  | 'stock_via_update'
  | 'coupon_large'
  | 'coupon_open_ended'
  | 'many_products'
  | 'delete'
  | 'cancel'
  | 'refund'
  | 'return_decision';

/** What the assistant is told, in plain words (no thresholds). */
export const REASON_TEXT: Record<Reason, string> = {
  price_drop: 'a large price drop',
  price_zero: 'a price set to zero',
  derived_price: 'a discount that sets the price',
  stock_via_update: 'a stock count sent through a product update',
  coupon_large: 'a large coupon',
  coupon_open_ended: 'a coupon with no end date or no use limit',
  many_products: 'many product changes in a short time',
  delete: 'a delete',
  cancel: 'an order cancellation',
  refund: 'a refund',
  return_decision: 'a decision on a customer return',
};

/** Product keys that carry a shopper-facing price. A new price-bearing key must be added here (tests/unit/agent-change-guard.test.ts fails otherwise). */
export const PRODUCT_PRICE_KEYS = ['price', 'compareAtPrice'] as const;
/** Keys from which the service derives the price: judged as risky unless they only clear the discount. */
export const PRODUCT_DERIVED_PRICE_KEYS = ['discountType', 'discountValue'] as const;

type Num = number | null | undefined;

/**
 * A price (or compare-at price) is risky when it is set to zero, or when it ends more than `priceDropPercent` below its value at the START of
 * the rolling window (`baseline`), so several small cuts in a row add up. With no change in the window the baseline is the current value.
 */
export function priceReasons(o: {
  changes: Record<string, unknown>;
  current: Record<string, Num>;
  baseline: Record<string, number | undefined>;
  s: AgentApprovalSettings;
  /** false when the journal read hit its row cap: the window's oldest changes are missing, so any cut waits (fail closed). */
  windowComplete?: boolean;
}): Reason[] {
  const out = new Set<Reason>();
  for (const k of PRODUCT_PRICE_KEYS) {
    const next = o.changes[k];
    if (typeof next !== 'number') continue; // omitted, or cleared with null (a cleared compare-at only removes a discount badge)
    if (next === 0) out.add('price_zero');
    // The HIGHER of the window start and the live price: a cut is measured from the highest price the window saw, so a price the
    // merchant raised after the window started cannot hide a drop, and stepped cuts (100 -> 95 -> 90 ...) add up.
    const cur = o.current[k];
    const start = o.baseline[k];
    const base =
      typeof start === 'number' && typeof cur === 'number' ? Math.max(start, cur) : (start ?? cur);
    if (typeof base === 'number' && base > 0 && next < base) {
      // integer maths: (base - next) / base > pct / 100
      if (o.windowComplete === false || (base - next) * 100 > base * o.s.priceDropPercent)
        out.add('price_drop');
    }
  }
  const dt = o.changes.discountType;
  const dv = o.changes.discountValue;
  if ((dt !== undefined && dt !== null) || (dv !== undefined && dv !== null))
    out.add('derived_price');
  return [...out];
}

export interface CouponFacts {
  type: string;
  value: number;
  isActive: boolean;
  expiresAt: Date | string | null;
  usageLimit: number | null;
}

/** Judged on the state the coupon WILL have, and only while it is active (an inactive coupon costs nothing until it is switched on). */
export function couponReasons(c: CouponFacts, s: AgentApprovalSettings): Reason[] {
  if (!c.isActive) return [];
  const out = new Set<Reason>();
  if (c.type === 'percentage' && c.value > s.couponPercent) out.add('coupon_large');
  if (c.type === 'fixed' && c.value > s.couponFixedMinor) out.add('coupon_large');
  if (!c.expiresAt || c.usageLimit === null || c.usageLimit === undefined)
    out.add('coupon_open_ended');
  return [...out];
}
