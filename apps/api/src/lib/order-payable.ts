/** What every path answers (HTTP 409) for an order that is closed. */
export const ORDER_NOT_PAYABLE = {
  code: 'ORDER_NOT_PAYABLE',
  message: 'This order can no longer be paid',
} as const;
/** What every path answers (HTTP 409) for an order whose money was already taken. */
export const ORDER_ALREADY_PAID = {
  code: 'ORDER_ALREADY_PAID',
  message: 'This order already has a settled payment',
} as const;

export type PaymentRefusal = typeof ORDER_NOT_PAYABLE | typeof ORDER_ALREADY_PAID;

/**
 * THE rule for opening a new payment: null when the order can be paid, else why not. A cancelled or refunded order is closed; a
 * paid or disputed one already took the shopper's money. No invoice, link or COD row may be minted for either. One copy for the
 * shopper's checkout, the merchant's payment link and the chat bridge (pure: the bridge service imports it). It is about NEW
 * payments only: money that arrives on an earlier one is always recorded (MONEY-FACT-1, the webhook section in packages/repo).
 */
export function paymentRefusal(order: {
  status: string;
  paymentStatus: string;
}): PaymentRefusal | null {
  if (
    order.status === 'cancelled' ||
    order.status === 'refunded' ||
    order.paymentStatus === 'refunded'
  )
    return ORDER_NOT_PAYABLE;
  if (order.paymentStatus === 'paid' || order.paymentStatus === 'disputed')
    return ORDER_ALREADY_PAID;
  return null;
}

/** Is this error one of the two refusals above? (a final answer, not an outage to retry) */
export const isPaymentRefusal = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null)?.code;
  return code === ORDER_NOT_PAYABLE.code || code === ORDER_ALREADY_PAID.code;
};
