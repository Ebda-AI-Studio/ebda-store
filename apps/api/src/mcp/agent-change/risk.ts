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

/** What the assistant already did to one price of one product inside the rolling window (from its journaled changes). */
export interface PriceHistory {
  /** The SUM of the assistant's own decreases (before minus after, each one); merchant edits are never part of it. */
  cuts: number;
  /** The highest price seen in the window: every journaled before and after. */
  high: number;
}

/**
 * The history of price `key` from the assistant's journaled changes to ONE product in the window (each row's `fields`): the sum of its own
 * decreases (before minus after) and the highest before/after seen. A merchant's own edit is not in this journal, so it adds nothing to `cuts`.
 */
export function priceHistoryOf(
  rows: Array<Record<string, { before: unknown; after: unknown }>>,
  key: string
): PriceHistory | undefined {
  let cuts = 0;
  let high = 0;
  let seen = false;
  for (const fields of rows) {
    const { before, after } = fields[key] ?? {};
    if (typeof before !== 'number') continue;
    seen = true;
    high = Math.max(high, before);
    if (typeof after === 'number') {
      high = Math.max(high, after);
      if (after < before) cuts += before - after;
    }
  }
  return seen ? { cuts, high } : undefined;
}

/**
 * A price (or compare-at price) is risky when it is set to zero, or when the assistant's cumulative cut would pass `priceDropPercent`.
 * The guarded quantity is the SUM of the assistant's own decreases on that price inside the window (this change included) as a share of the
 * HIGHEST price the product had in the window (journaled values plus the live one). Stepped cuts therefore add up, and a price the merchant
 * raises mid-window neither resets the sum nor shrinks the high mark. A raise by the assistant is not a cut.
 */
export function priceReasons(o: {
  changes: Record<string, unknown>;
  current: Record<string, Num>;
  history: Record<string, PriceHistory | undefined>;
  s: AgentApprovalSettings;
  /** false when the journal read hit its row cap: the window's oldest changes are missing, so any cut waits (fail closed). */
  windowComplete?: boolean;
}): Reason[] {
  const out = new Set<Reason>();
  for (const k of PRODUCT_PRICE_KEYS) {
    const next = o.changes[k];
    if (typeof next !== 'number') continue; // omitted, or cleared with null (a cleared compare-at only removes a discount badge)
    if (next === 0) out.add('price_zero');
    const cur = o.current[k];
    if (typeof cur !== 'number' || !(next < cur)) continue; // not a cut (a raise, or no live price to cut from)
    const h = o.history[k];
    const cuts = (h?.cuts ?? 0) + (cur - next);
    const high = Math.max(h?.high ?? 0, cur);
    // integer maths: cuts / high > pct / 100
    if (high > 0 && (o.windowComplete === false || cuts * 100 > high * o.s.priceDropPercent))
      out.add('price_drop');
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
