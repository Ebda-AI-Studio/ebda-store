// The delivery fee of an order, in integer piastres, from the order's own columns (AHMAD-LIST-D1-D10 D8, REFUND-DELIVERY-FEE-1216).
// One place for the VAT split, shared by the refund plan (returns.ts) and the credit note (fiscal.ts), so what is refunded and what
// the document states can never be two calculations.
import { mulDivRound } from './tax';

type Row = Record<string, unknown>;
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0;

/**
 * The part of the order tax that belongs to the goods. VAT added on top also covers the shipping and the COD fee, and that part is
 * not owed back while they are kept. VAT inside the prices never changes what is owed, and an order without a recorded taxable
 * amount keeps its whole tax on the goods.
 */
export function goodsTaxOf(o: Row): number {
  const goods = Math.max(0, num(o.subtotal) - num(o.discount));
  const base = num(o.taxable_amount);
  return o.tax_included_in_price === 1 || base <= goods
    ? num(o.tax)
    : mulDivRound(num(o.tax), goods, base);
}

/**
 * What giving the delivery fee back adds to a refund of every line: the shipping and, when the VAT is added on top of the prices,
 * the VAT that was charged on it. 0 for an order with no delivery fee.
 */
export function deliveryFeeOfOrder(o: Row): number {
  const shipping = Math.max(0, num(o.shipping));
  if (shipping === 0) return 0;
  const included = o.tax_included_in_price === 1;
  return shipping + (included ? 0 : Math.max(0, num(o.tax) - goodsTaxOf(o)));
}
