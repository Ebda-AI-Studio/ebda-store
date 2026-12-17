/**
 * The words for every event on a MERCHANT's order timeline (the admin order page and the orders app read this one table).
 * A kind is an order audit action (`order.refund_via_provider`) or a status (`order.shipped`, from the status OrderEvent).
 * tests/unit/order-event-labels.test.ts fails when the API writes an order action or status with no entry here, so a new event
 * cannot reach a merchant as its raw name. (A shopper sees a smaller allow-list, worded in apps/web shopper-order-status.ts.)
 */
// pq-allow(unused-export): the table the guard test (tests/unit/order-event-labels.test.ts) walks; the pages read it through orderEventLabel
export const ORDER_EVENT_LABELS: Record<string, { en: string; ar: string }> = {
  // placed
  'order.created': { en: 'Order placed', ar: 'تم إنشاء الطلب' },
  'order.admin_created': { en: 'Order entered by the store', ar: 'تم تسجيل الطلب من المتجر' },
  'order.created_by_assistant': {
    en: 'Order created by the assistant',
    ar: 'تم إنشاء الطلب بواسطة المساعد',
  },
  // status
  'order.status_changed': { en: 'Status updated', ar: 'تحديث الحالة' },
  'order.status.updated': { en: 'Status updated', ar: 'تحديث الحالة' },
  'order.status_updated': { en: 'Status updated', ar: 'تحديث الحالة' },
  'order.pending': { en: 'Order placed', ar: 'تم استلام الطلب' },
  'order.awaiting_payment_confirmation': {
    en: 'Waiting for payment confirmation',
    ar: 'في انتظار تأكيد الدفع',
  },
  'order.confirmed': { en: 'Order confirmed', ar: 'تم تأكيد الطلب' },
  'order.processing': { en: 'Being prepared', ar: 'جاري تجهيز الطلب' },
  'order.shipped': { en: 'Order shipped', ar: 'تم شحن الطلب' },
  'order.delivered': { en: 'Order delivered', ar: 'تم تسليم الطلب' },
  'order.cancelled': { en: 'Order cancelled', ar: 'إلغاء الطلب' },
  'order.cancelled_by_customer': { en: 'Cancelled by the customer', ar: 'العميل ألغى الطلب' },
  'order.cancelled_after_erasure': {
    en: "Cancelled after the customer's data was erased",
    ar: 'تم إلغاء الطلب بعد مسح بيانات العميل',
  },
  'order.refunded': { en: 'Order refunded', ar: 'تم استرداد المبلغ' },
  // money
  'order.mark_paid': { en: 'Marked as paid', ar: 'تم التأشير بالدفع' },
  'order.note_added': { en: 'Note added', ar: 'تمت إضافة ملاحظة' },
  'order.payment_link_issued': { en: 'Payment link issued', ar: 'تم إصدار رابط الدفع' },
  'order.payment_refreshed': { en: 'Payment status refreshed', ar: 'تم تحديث حالة الدفع' },
  'order.partial_refund': { en: 'Partial refund recorded', ar: 'تم تسجيل استرداد جزئي' },
  'order.refund_via_provider': {
    en: 'Refund sent through the payment provider',
    ar: 'تم الاسترداد عبر مزوّد الدفع',
  },
  'order.refund_status_refreshed': {
    en: 'Refund status refreshed',
    ar: 'تم تحديث حالة الاسترداد',
  },
  'order.cash_on_delivery_set': {
    en: 'Cash on delivery set',
    ar: 'تم ضبط الدفع عند الاستلام',
  },
  'order.cod_marked_paid': {
    en: 'Cash on delivery marked as paid',
    ar: 'تم تأكيد تحصيل الدفع عند الاستلام',
  },
  'order.cod_bulk_marked_paid': {
    en: 'Cash on delivery marked as paid (bulk)',
    ar: 'تم تأكيد تحصيل الدفع عند الاستلام (دفعة واحدة)',
  },
  'order.cod_outcome': {
    en: 'Cash on delivery outcome recorded',
    ar: 'تم تسجيل نتيجة الدفع عند الاستلام',
  },
  'order.instapay_confirmed': { en: 'InstaPay transfer confirmed', ar: 'تم تأكيد تحويل إنستاباي' },
  'order.instapay_proof_from_chat': {
    en: 'InstaPay proof received from chat',
    ar: 'وصل إثبات تحويل إنستاباي من المحادثة',
  },
  'order.instapay_receipt_rejected': {
    en: 'InstaPay receipt rejected',
    ar: 'تم رفض إيصال إنستاباي',
  },
  'order.receipts_retried': {
    en: 'Receipt emails retried',
    ar: 'تمت إعادة محاولة إرسال الإيصالات',
  },
  // overrides by the store
  'order.coupon_override': { en: 'Coupon rules overridden', ar: 'تم تجاوز شروط الكوبون' },
  'order.stock_override': { en: 'Placed over a stock shortage', ar: 'الطلب اتسجل رغم نقص المخزون' },
  'order.moq_override': {
    en: 'Minimum quantity overridden',
    ar: 'تم تجاوز الحد الأدنى للكمية',
  },
  'order.shipping_override': {
    en: 'Shipping rules overridden',
    ar: 'تم تجاوز قواعد الشحن',
  },
};

/** The words for an order event kind; a kind with no entry reads as a neutral update, never as its raw name. */
export function orderEventLabel(kind: string, locale: 'en' | 'ar'): string {
  const l = ORDER_EVENT_LABELS[kind];
  if (l) return l[locale];
  return locale === 'ar' ? 'تحديث على الطلب' : 'Order update';
}
