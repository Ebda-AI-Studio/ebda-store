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

/** The timeline events a shopper may be told about, besides a status change (the API sends only these; see order.routes.ts). */
const TIMELINE_EVENT: Record<string, readonly [ar: string, en: string]> = {
  'order.created': ['اتعمل الطلب', 'Order placed'],
  'order.status.updated': ['اتحدّثت حالة الطلب', 'Order status updated'],
  // Neutral on purpose: the row does not say whether the refund was partial, is still queued at the gateway, or is done.
  'order.partial_refund': ['اتسجّل استرداد جزئي', 'A partial refund was recorded'],
  'order.refund_via_provider': ['اتسجّل استرداد', 'A refund was recorded'],
};

/** A shipment's own steps, in our words (the carrier's free text is never sent to a shopper; see lib/customer-shipment.ts). */
const SHIPMENT_STEP: Record<string, readonly [ar: string, en: string]> = {
  created: ['اتسجّلت الشحنة', 'Shipment booked'],
  picked_up: ['شركة الشحن استلمت الشحنة', 'Picked up by the carrier'],
  in_transit: ['الشحنة في الطريق', 'In transit'],
  out_for_delivery: ['الشحنة خرجت للتوصيل', 'Out for delivery'],
  delivered: ['الشحنة اتسلّمت', 'Delivered'],
  failed: ['محاولة التوصيل ماتمّتش', 'Delivery attempt failed'],
  returned: ['الشحنة رجعت للمتجر', 'Returned to the store'],
  cancelled: ['الشحنة اتلغت', 'Shipment cancelled'],
};

/**
 * The words for one row of the shopper's order timeline, or null for a row it has no words for (an unknown event is left out,
 * never printed as its raw name). A status row (`order.<status>`) reads as that status; a shipment update has its own line.
 */
export function shopperTimelineLabel(kind: string, source: string, ar: boolean): string | null {
  const pick = (p: readonly [string, string]) => (ar ? p[0] : p[1]);
  if (TIMELINE_EVENT[kind]) return pick(TIMELINE_EVENT[kind]);
  if (source === 'shipment' && kind.startsWith('shipment.'))
    return pick(
      SHIPMENT_STEP[kind.slice('shipment.'.length)] ?? ['تحديث على الشحنة', 'Shipment update']
    );
  const m = /^order\.([a-z_]+)$/.exec(kind);
  if (m && m[1] in STATUS) return shopperOrderStatusLabel(m[1], ar);
  return null;
}

/** "Pending → Cancelled" in the shopper's words (the stored codes are never shown). */
export function shopperStatusChange(from: string, to: string, ar: boolean): string {
  return `${shopperOrderStatusLabel(from, ar)} ${ar ? '←' : '→'} ${shopperOrderStatusLabel(to, ar)}`;
}
