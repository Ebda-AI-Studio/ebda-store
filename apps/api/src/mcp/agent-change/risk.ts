import { priceCutBlocked, referencePriceOf } from '@ebda/shared';
import type { AgentApprovalSettings } from './settings';

/**
 * Pure risk rules for an assistant's change. Facts in, reasons out; no I/O, so every rule is tested on and off.
 * A reason makes the change wait for the merchant's approval inside the dashboard. The reasons (never the numbers) are what the assistant is told.
 */
export type Reason =
  | 'price_drop'
  | 'price_zero'
  | 'derived_price'
  | 'price_special'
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
  price_special:
    'a price change that cannot be checked on its own (sent together with other fields, or on a gold-rate or variant product): send a price on its own',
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

// The reference rule lives in @ebda/shared (agent-price-guard.ts): the store's Durable Object judges and writes a price in one step with
// the same functions, and these cards use them too.
export { referencePriceOf };

/**
 * A price (or compare-at price) is risky when it is set to zero, or when it is a cut to below (1 - `priceDropPercent`) x the REFERENCE price
 * (`referencePriceOf`): the price the merchant last set by hand in the window, or the window-start price. Stepped cuts therefore add up
 * (each is judged against the same reference), and nothing the assistant does, a raise included, moves the reference.
 */
export function priceReasons(o: {
  changes: Record<string, unknown>;
  current: Record<string, Num>;
  /** The reference price per key (`referencePriceOf`); a missing one falls back to the live price. */
  reference: Record<string, number | undefined>;
  s: AgentApprovalSettings;
  /** false when the journal read hit its row cap: the window's oldest changes are missing, so any cut waits (fail closed). */
  windowComplete?: boolean;
}): Reason[] {
  const out = new Set<Reason>();
  for (const k of PRODUCT_PRICE_KEYS) {
    const next = o.changes[k];
    if (typeof next !== 'number') continue; // omitted, or cleared with null (a cleared compare-at only removes a discount badge)
    if (next === 0) out.add('price_zero');
    if (
      priceCutBlocked({
        next,
        cur: o.current[k],
        reference: o.reference[k],
        pct: o.s.priceDropPercent,
        windowComplete: o.windowComplete,
      })
    )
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
