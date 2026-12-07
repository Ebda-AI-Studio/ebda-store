/**
 * The status line a SHOPPER reads on the order-status page opened from a link (`/o/<token>`). Egyptian Arabic first, with the
 * English mirror. An unknown status is a neutral label, never the raw snake_case token.
 */
const STATUS: Record<string, readonly [ar: string, en: string]> = {
  pending: ['مستني التأكيد', 'Awaiting confirmation'],
  // InstaPay: the order is held for the shopper until the store sees the transfer
  awaiting_payment_confirmation: ['بانتظار التحويل', 'Waiting for your transfer'],
  confirmed: ['اتأكد', 'Confirmed'],
  processing: ['بيتجهّز', 'Being prepared'],
  shipped: ['اتشحن', 'Shipped'],
  delivered: ['اتسلّم', 'Delivered'],
  cancelled: ['اتلغى', 'Cancelled'],
  refunded: ['اتردّ', 'Refunded'],
};

export function shopperOrderStatusLabel(status: string, ar: boolean): string {
  const pair = STATUS[status] ?? ['قيد المتابعة', 'In progress'];
  return ar ? pair[0] : pair[1];
}
