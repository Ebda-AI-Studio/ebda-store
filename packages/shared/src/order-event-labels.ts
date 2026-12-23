/**
 * The words for every event on a MERCHANT's order timeline (the admin order page and the orders app read this one table).
 * A kind is an order audit action (`order.refund_via_provider`) or a status (`order.shipped`, from the status OrderEvent).
 * tests/unit/order-event-labels.test.ts fails when the API writes an order action or status with no entry here, so a new event
 * cannot reach a merchant as its raw name. (A shopper sees a smaller allow-list, worded in apps/web shopper-order-status.ts.)
 */
import { getProviderEntry } from './providers/catalog';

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
    en: "Order checked after the customer's data was erased",
    ar: 'تمت مراجعة الطلب بعد مسح بيانات العميل',
  },
  'order.refunded': { en: 'Order refunded', ar: 'تم استرداد المبلغ' },
  // money
  'order.mark_paid': { en: 'Marked as paid', ar: 'تم التأشير بالدفع' },
  'order.note_added': { en: 'Note added', ar: 'تمت إضافة ملاحظة' },
  'order.payment_link_issued': { en: 'Payment link issued', ar: 'تم إصدار رابط الدفع' },
  'order.payment_refreshed': { en: 'Payment status checked', ar: 'تم فحص حالة الدفع' },
  'order.backorder_paid_back': {
    en: 'Cancelled item paid back by hand',
    ar: 'فلوس صنف ملغي اترجعت للعميل',
  },
  'order.partial_refund': { en: 'Partial refund recorded', ar: 'تم تسجيل استرداد جزئي' },
  'order.refund_via_provider': {
    en: 'Refund sent through the payment provider',
    ar: 'تم إرسال الاسترداد عبر مزوّد الدفع',
  },
  'order.refund_status_refreshed': {
    en: 'Refund status checked',
    ar: 'تم فحص حالة الاسترداد',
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
    en: 'Electronic tax receipts retried',
    ar: 'تمت إعادة محاولة إصدار إيصالات الضرائب الإلكترونية',
  },
  'order.instapay_refund_recorded': {
    en: 'InstaPay refund recorded',
    ar: 'تم تسجيل استرداد إنستاباي',
  },
  'order.instapay_refund_replayed': {
    en: 'InstaPay refund already recorded (repeat ignored)',
    ar: 'استرداد إنستاباي متسجّل قبل كده (تم تجاهل التكرار)',
  },
  'order.instapay_confirm_repeated': {
    en: 'InstaPay confirmation repeated (already confirmed)',
    ar: 'تأكيد إنستاباي اتكرر (الطلب مؤكد قبل كده)',
  },
  'order.invoice.email-queued': {
    en: 'Invoice email queued',
    ar: 'تم وضع إيميل الفاتورة في الإرسال',
  },
  // written on the order by the assistant and by background jobs, outside the `order.` prefix
  'shipment.booked': { en: 'Shipment booked', ar: 'تم حجز الشحنة' },
  'shipment.cancelled': { en: 'Shipment cancelled', ar: 'تم إلغاء الشحنة' },
  'eta.receipt_retried': {
    en: 'Electronic tax receipt resubmitted',
    ar: 'تمت إعادة تقديم إيصال الضرائب الإلكتروني',
  },
  'admin.export.orders': { en: 'Orders exported', ar: 'تم تصدير الطلبات' },
  'affiliate.order_link_failed': {
    en: 'Affiliate link could not be recorded',
    ar: 'تعذّر تسجيل رابط الأفلييت',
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
  // filed on the return, shown on the order's timeline too: the same words as RETURN_EVENT_LABELS
  'return.completed': { en: 'Return completed', ar: 'الإرجاع اكتمل' },
  'return.exchange_completed': { en: 'Exchange completed', ar: 'الاستبدال اكتمل' },
};

/** The words for an order event kind; a kind with no entry reads as a neutral update, never as its raw name. */
export function orderEventLabel(kind: string, locale: 'en' | 'ar'): string {
  const l = ORDER_EVENT_LABELS[kind];
  if (l) return l[locale];
  if (kind.startsWith('shipment.')) return locale === 'ar' ? 'تحديث على الشحنة' : 'Shipment update';
  return locale === 'ar' ? 'تحديث على الطلب' : 'Order update';
}

const ACTOR_ROLE_WORDS: Record<string, { en: string; ar: string }> = {
  store_admin: { en: 'store admin', ar: 'مدير متجر' },
  staff: { en: 'staff', ar: 'موظف' },
  super_admin: { en: 'platform admin', ar: 'مدير عام' },
};

/** The words for the role of whoever did something on a timeline; an unknown role has none (the caller shows no role). */
export function actorRoleWord(role: string, locale: 'en' | 'ar'): string | undefined {
  return ACTOR_ROLE_WORDS[role]?.[locale];
}

/** The remarks our own booking code writes into a shipment's history, worded for the merchant (stored text is mapped when shown). */
const SHIPMENT_REMARKS: Record<string, { en: string; ar: string }> = {
  'Updated by the merchant': { en: 'Updated by the store', ar: 'اتحدّثت من المتجر' },
  'Cancelled with carrier': { en: 'Cancelled with the carrier', ar: 'اتلغت عند شركة الشحن' },
  'Marked cancelled by the merchant (carrier did not cancel)': {
    en: 'Marked cancelled by the store (the carrier did not cancel)',
    ar: 'المتجر سجّلها ملغية (شركة الشحن ما لغتهاش)',
  },
  'Cancelled (nothing was booked with the carrier)': {
    en: 'Cancelled (nothing was booked with a carrier)',
    ar: 'اتلغت (ماكانش فيه حجز عند شركة شحن)',
  },
};

/**
 * The words for the remark of a shipment history entry. The booking writes `Shipment created via <carrier code>`: the carrier is named
 * as the store shows it (Bosta / بوسطة), and `manual` (the store ships it itself) has words of its own. Any other text is a carrier's
 * own wording and stays as it is.
 */
export function shipmentRemarkLabel(text: string, locale: 'en' | 'ar'): string {
  const created = /^Shipment created via (\S+)$/.exec(text);
  if (created) {
    const code = created[1];
    if (code === 'manual')
      return locale === 'ar'
        ? 'المتجر هو اللي بيشحن الطلب بنفسه'
        : 'The store ships this order itself';
    const name = getProviderEntry(code)?.name[locale] ?? code;
    return locale === 'ar' ? `تم إنشاء الشحنة مع ${name}` : `Shipment created with ${name}`;
  }
  return SHIPMENT_REMARKS[text]?.[locale] ?? text;
}

/** The words for every event on a MERCHANT's return timeline (guarded by the same test: every `resourceType: 'return'` action). */
// pq-allow(unused-export): the table the guard test walks; the page reads it through returnEventLabel
export const RETURN_EVENT_LABELS: Record<string, { en: string; ar: string }> = {
  'return.created': { en: 'Return requested', ar: 'تم إنشاء طلب الإرجاع' },
  'return.approved': { en: 'Return approved', ar: 'تمت الموافقة على الإرجاع' },
  'return.rejected': { en: 'Return rejected', ar: 'تم رفض الإرجاع' },
  'return.cancelled': { en: 'Return cancelled', ar: 'تم إلغاء الإرجاع' },
  'return.received': { en: 'Items received', ar: 'تم استلام البضاعة' },
  // no money word: an exchange, or a refund not paid out yet, completes under the same action
  'return.completed': { en: 'Return completed', ar: 'الإرجاع اكتمل' },
  'return.tracking_updated': { en: 'Tracking number updated', ar: 'تم تحديث رقم التتبع' },
  // the merchant opened it from the admin (New return / partial refund); rows stored before this table read properly too
  'return.created_by_merchant': { en: 'Return opened by the store', ar: 'المتجر فتح طلب الإرجاع' },
};

/** The words for a return event kind (rows already stored included); an unworded kind is a neutral update, never its raw name. */
export function returnEventLabel(kind: string, locale: 'en' | 'ar'): string {
  const l = RETURN_EVENT_LABELS[kind];
  if (l) return l[locale];
  return locale === 'ar' ? 'تحديث على الإرجاع' : 'Return update';
}

/**
 * The merchant's words for an order STATUS (the chips `pending → confirmed` on both order timelines, the status badge of the
 * orders app). Egyptian Arabic and English. A status with no entry reads as a neutral word, never the stored code and never nothing.
 */
const ORDER_STATUS_WORDS: Record<string, { en: string; ar: string }> = {
  pending: { en: 'New', ar: 'جديد' },
  awaiting_payment_confirmation: { en: 'Awaiting InstaPay', ar: 'بانتظار إنستاباي' },
  confirmed: { en: 'Confirmed', ar: 'مؤكّد' },
  processing: { en: 'Processing', ar: 'قيد التجهيز' },
  shipped: { en: 'Shipped', ar: 'تم الشحن' },
  delivered: { en: 'Delivered', ar: 'تم التوصيل' },
  cancelled: { en: 'Cancelled', ar: 'ملغى' },
  refunded: { en: 'Refunded', ar: 'مُسترد' },
  disputed: { en: 'Disputed', ar: 'فيه نزاع' },
};

/** The merchant's word for a status; an unknown (future) status reads as a neutral word, so it is never invisible. */
export function orderStatusWord(status: string, locale: 'en' | 'ar'): string {
  return ORDER_STATUS_WORDS[status]?.[locale] ?? (locale === 'ar' ? 'حالة أخرى' : 'Other status');
}
