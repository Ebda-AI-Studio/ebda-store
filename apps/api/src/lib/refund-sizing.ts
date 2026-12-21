/**
 * REFUND-LIKE-SHOPIFY-1221: how much a merchant-sized refund really pays back. Pure, integer piastres, no I/O: the server is the only
 * judge of the figure (a client number is a request). The merchant may LOWER the refund to any amount, never raise it above what is
 * refundable, and a delivery-fee request is clamped to what is left of the shipping paid (a clamp, never a rejection: M13).
 */
export interface RefundSizeInput {
  /** what the ticked lines pay back (the quote's estimate); 0 when no line is ticked */
  goods: number;
  /** ticked at least one line */
  hasLines: boolean;
  /** delivery fee not yet paid back (the quote's `shippingRefundable`) */
  shippingLeft: number;
  shipping?: { mode: 'full' } | { mode: 'amount'; amount: number };
  /** the amount the merchant typed (the TOTAL to pay back), if any */
  amount?: number;
  /** the order's ONE refundable balance (the quote's `refundable`) */
  refundable: number;
}

export interface RefundSize {
  /** what is paid back (piastres, 0 when nothing can be) */
  final: number;
  /** what the client asked for (typed amount, else lines + delivery) */
  requested: number;
  /** the delivery-fee part of `final` */
  shipping: number;
  clamped: boolean;
  /** the unchanged lines-only return (return document, restock) applies: lines at their own value, no delivery fee */
  linesAtFullValue: boolean;
}

const whole = (n: number): number => (Number.isSafeInteger(n) && n > 0 ? n : 0);

export function sizeRefund(i: RefundSizeInput): RefundSize {
  const goods = whole(i.goods);
  const shippingLeft = whole(i.shippingLeft);
  const shipAsked =
    i.shipping === undefined
      ? 0
      : i.shipping.mode === 'full'
        ? shippingLeft
        : Math.min(whole(i.shipping.amount), shippingLeft);
  const requested = i.amount !== undefined ? whole(i.amount) : goods + shipAsked;
  const final = Math.min(requested, whole(i.refundable));
  const shipping = Math.min(shipAsked, final);
  return {
    final,
    requested,
    shipping,
    clamped: final < requested,
    linesAtFullValue:
      i.hasLines && shipping === 0 && (i.amount === undefined || final === goods) && final > 0,
  };
}
