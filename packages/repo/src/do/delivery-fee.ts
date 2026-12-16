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
 * The VAT charged on the shipping alone, when VAT is added on top of the prices. The taxable amount also holds the COD fee, whose
 * VAT the shop keeps, so the shipping's part is the tax prorated on `shipping / taxable amount`, never "everything that is not the
 * goods". 0 when the VAT is inside the prices, when the order has no shipping, or when nothing but the goods was taxed.
 */
export function shippingVatOf(o: Row): number {
  const shipping = Math.max(0, num(o.shipping));
  if (shipping === 0 || o.tax_included_in_price === 1) return 0;
  const goods = Math.max(0, num(o.subtotal) - num(o.discount));
  const base = num(o.taxable_amount);
  if (base <= goods) return 0;
  const nonGoodsTax = Math.max(0, num(o.tax) - goodsTaxOf(o));
  return Math.min(nonGoodsTax, mulDivRound(num(o.tax), Math.min(shipping, base), base));
}

/**
 * What giving the delivery fee back adds to a refund of every line: the shipping and the VAT that was charged on it (not the VAT of
 * the COD fee, which the shop keeps). 0 for an order with no delivery fee.
 */
export function deliveryFeeOfOrder(o: Row): number {
  const shipping = Math.max(0, num(o.shipping));
  return shipping === 0 ? 0 : shipping + shippingVatOf(o);
}
