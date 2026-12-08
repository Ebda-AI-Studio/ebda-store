/**
 * THE rule for opening a new payment: a cancelled or refunded order is closed, no invoice, link or COD row may be minted for it.
 * One copy for the shopper's checkout, the merchant's payment link and the chat bridge (pure: the bridge service imports it). It is
 * about NEW payments only: money that arrives on an earlier one is always recorded (MONEY-FACT-1, the webhook section in
 * packages/repo).
 */
export const isClosedForPayment = (order: { status: string }): boolean =>
  order.status === 'cancelled' || order.status === 'refunded';

/** What every path answers for such an order (HTTP 409). */
export const ORDER_NOT_PAYABLE = {
  code: 'ORDER_NOT_PAYABLE',
  message: 'This order can no longer be paid',
} as const;
