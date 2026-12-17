/**
 * The words for the payment events on a MERCHANT's order page (the "payment events" timeline): the event type, the payment statuses
 * of the chips, the reason and the provider's status in the note. Stored text is mapped WHEN SHOWN, so rows already written read
 * properly too. A code with no entry reads as a neutral sentence, never as its raw name.
 *
 * Every entry is worded for what the code writing it can mean in EVERY outcome it is written for: a request is not a result
 * (`refund_initiated` is a claim written BEFORE the provider is asked), a held row is not a settled one.
 * tests/unit/payment-event-labels.test.ts scans the API sources for the event types and reasons they write and fails for any
 * without an English and an Arabic entry.
 */
import { getProviderEntry } from './providers/catalog';

type Words = { en: string; ar: string };
type Locale = 'en' | 'ar';

// pq-allow(unused-export): the table the guard test (tests/unit/payment-event-labels.test.ts) walks; the page reads it through paymentEventLabel
export const PAYMENT_EVENT_TYPE_LABELS: Record<string, Words> = {
  created: { en: 'Payment created', ar: 'تم إنشاء الدفعة' },
  status_change: { en: 'Payment status changed', ar: 'تغيّرت حالة الدفعة' },
  webhook: { en: 'Message received from the payment provider', ar: 'وصلت رسالة من مزوّد الدفع' },
  refund: { en: 'Refund recorded', ar: 'تم تسجيل استرداد' },
  admin_action: { en: 'Action by the store', ar: 'إجراء من المتجر' },
  reconciliation: {
    en: "Payment checked against the provider's record",
    ar: 'تمت مراجعة الدفعة على سجل مزوّد الدفع',
  },
  webhook_confirmed: {
    en: "Provider message checked and matches the provider's own record",
    ar: 'رسالة مزوّد الدفع اتراجعت وبتطابق سجله',
  },
  webhook_corrected: {
    en: "Provider message differed from the provider's own record; the record was applied",
    ar: 'رسالة مزوّد الدفع اختلفت عن سجله، واتطبّق السجل',
  },
  // a refund attempt, in the order it is written (claim first, outcome after)
  refund_initiated: {
    en: 'Refund requested from the provider (outcome not known yet)',
    ar: 'طُلب الاسترداد من مزوّد الدفع (النتيجة لسه مش معروفة)',
  },
  refund_completed: {
    en: 'Refund request accepted by the provider',
    ar: 'مزوّد الدفع قبل طلب الاسترداد',
  },
  refund_failed: {
    en: 'Refund request failed, nothing was refunded',
    ar: 'طلب الاسترداد فشل، ومفيش فلوس اترجعت',
  },
  refund_indeterminate: {
    en: 'Refund outcome unknown: check with the provider',
    ar: 'نتيجة الاسترداد مش معروفة: راجع مزوّد الدفع',
  },
  refund_reconciled: {
    en: 'Refund settled by the store (refunded outside the platform)',
    ar: 'المتجر سوّى الاسترداد (اترجّع خارج المنصة)',
  },
  refund_webhook_absorbed: {
    en: "Provider's refund notice matched a refund request already made",
    ar: 'إشعار الاسترداد من المزوّد طابق طلب استرداد اتعمل قبل كده',
  },
  refund_reconcile_review: {
    en: 'Refund needs a human check',
    ar: 'الاسترداد محتاج مراجعة',
  },
  // rows stored under earlier names
  webhook_received: {
    en: 'Message received from the payment provider',
    ar: 'وصلت رسالة من مزوّد الدفع',
  },
  retry: { en: 'Retry attempt', ar: 'محاولة إعادة' },
  expired: { en: 'Payment expired', ar: 'انتهت صلاحية الدفعة' },
  cancelled: { en: 'Payment cancelled', ar: 'تم إلغاء الدفعة' },
  completed: { en: 'Payment completed', ar: 'اكتملت الدفعة' },
  failed: { en: 'Payment failed', ar: 'فشلت الدفعة' },
};

/** The payment statuses (the `PaymentStatus` enum). */
// pq-allow(unused-export): the table the guard test walks; the page reads it through paymentStatusWord
export const PAYMENT_STATUS_WORDS: Record<string, Words> = {
  pending: { en: 'Pending', ar: 'في الانتظار' },
  processing: { en: 'Processing', ar: 'جاري المعالجة' },
  completed: { en: 'Paid', ar: 'تم الدفع' },
  failed: { en: 'Failed', ar: 'فشلت' },
  cancelled: { en: 'Cancelled', ar: 'ملغية' },
  expired: { en: 'Expired', ar: 'منتهية' },
  refunded: { en: 'Refunded', ar: 'مُستردة' },
  partially_refunded: { en: 'Partly refunded', ar: 'مُستردة جزئيًا' },
  disputed: { en: 'Disputed', ar: 'فيها نزاع' },
  cod_pending: { en: 'Cash on delivery, to collect', ar: 'دفع عند الاستلام، لسه هيتحصّل' },
};

/** `details.reason` values the payment code writes (and a few the refund sweeps write). */
// pq-allow(unused-export): the table the guard test walks; the page reads it through paymentDetailsText
export const PAYMENT_REASON_WORDS: Record<string, Words> = {
  manual_refund_status_refresh: {
    en: 'The store checked the refund with the provider',
    ar: 'المتجر راجع الاسترداد مع مزوّد الدفع',
  },
  paid_amount_mismatch: {
    en: 'The provider reported a paid amount different from the expected one',
    ar: 'مزوّد الدفع بلّغ بمبلغ مدفوع مختلف عن المتوقع',
  },
  provider_status_confirmed_paid: {
    en: "The provider's own record says the payment was paid",
    ar: 'سجل مزوّد الدفع بيقول إن الدفعة اتدفعت',
  },
  provider_status_confirmed_failed: {
    en: "The provider's own record says the payment ended without being paid",
    ar: 'سجل مزوّد الدفع بيقول إن الدفعة انتهت من غير ما تتدفع',
  },
  provider_paid_on_terminal_order: {
    en: 'The provider reported a payment on an order that was already closed',
    ar: 'مزوّد الدفع بلّغ بدفعة على طلب كان اتقفل',
  },
  cod_collected_on_delivery: {
    en: 'Cash collected on delivery',
    ar: 'اتحصّلت الفلوس عند الاستلام',
  },
  cod_marked_paid: {
    en: 'Cash on delivery marked as paid by the store',
    ar: 'المتجر سجّل تحصيل الدفع عند الاستلام',
  },
  cod_bulk_marked_paid: {
    en: 'Cash on delivery marked as paid by the store (bulk)',
    ar: 'المتجر سجّل تحصيل الدفع عند الاستلام (دفعة واحدة)',
  },
  manual_refund_recorded: {
    en: 'A refund made outside the platform was recorded',
    ar: 'اتسجّل استرداد اتعمل خارج المنصة',
  },
  merchant_confirmed_instapay_transfer: {
    en: 'The store confirmed the InstaPay transfer arrived',
    ar: 'المتجر أكّد إن تحويل إنستاباي وصل',
  },
  instapay_confirmation_window_expired: {
    en: 'The InstaPay confirmation window ended without a confirmation',
    ar: 'مهلة تأكيد إنستاباي خلصت من غير تأكيد',
  },
  customer_receipt_submitted: {
    en: 'The customer sent a transfer receipt, not reviewed yet',
    ar: 'العميل بعت إيصال التحويل، ولسه متراجعش',
  },
  merchant_rejected_receipt: {
    en: 'The store rejected the transfer receipt',
    ar: 'المتجر رفض إيصال التحويل',
  },
  merchant_recorded_instapay_refund: {
    en: 'The store recorded an InstaPay refund',
    ar: 'المتجر سجّل استرداد إنستاباي',
  },
  open_claim_id_unverified: {
    en: 'The provider reported a completed refund that could not be matched to a request; held for review',
    ar: 'مزوّد الدفع بلّغ باسترداد مكتمل ومقدرناش نطابقه بطلب، واتحجز للمراجعة',
  },
  refund_amount_not_reported: {
    en: 'The provider reported a completed refund without its amount; held for review',
    ar: 'مزوّد الدفع بلّغ باسترداد مكتمل من غير المبلغ، واتحجز للمراجعة',
  },
  refund_provenance_unknown: {
    en: 'The provider reported a completed refund we cannot trace to a request; held for review',
    ar: 'مزوّد الدفع بلّغ باسترداد مكتمل مش عارفين نوصله بطلب، واتحجز للمراجعة',
  },
  claim_released_after_webhook_reported_it_completed: {
    en: 'A refund request was marked failed after the provider reported it completed: needs a human check',
    ar: 'طلب استرداد اتعلّم إنه فشل بعد ما مزوّد الدفع بلّغ إنه اكتمل: محتاج مراجعة',
  },
  reconciled_by_merchant: { en: 'The store settled this by hand', ar: 'المتجر سوّاها بنفسه' },
};

/** Where a confirmation came from (`details.source`); another source is simply not shown. */
const PAYMENT_SOURCE_WORDS: Record<string, Words> = {
  admin_refresh: { en: 'by the store, from the order page', ar: 'من المتجر، من صفحة الطلب' },
  guest_verify: { en: 'when the customer came back to the store', ar: 'لما العميل رجع للمتجر' },
  auto_cancel_sweep: {
    en: 'by the automatic check of unpaid orders',
    ar: 'من الفحص التلقائي للطلبات غير المدفوعة',
  },
};

const NEUTRAL_EVENT: Words = { en: 'Payment update', ar: 'تحديث على الدفعة' };
const NEUTRAL_STATUS: Words = { en: 'Other status', ar: 'حالة أخرى' };
const NEUTRAL_PROVIDER: Words = { en: 'Payment provider', ar: 'مزوّد الدفع' };
const NEUTRAL_PROVIDER_STATUS: Words = {
  en: 'The provider reported a status we do not recognise',
  ar: 'مزوّد الدفع بلّغ بحالة مش معروفة لينا',
};
const NEUTRAL_REASON: Words = { en: 'Details recorded', ar: 'اتسجّلت تفاصيل' };

/** The words for a payment event type; an unknown type is a neutral update, never its raw name. */
export function paymentEventLabel(type: string, locale: Locale): string {
  return (PAYMENT_EVENT_TYPE_LABELS[type] ?? NEUTRAL_EVENT)[locale];
}

/** The words for a payment status (chips); an unknown status is a neutral word. */
export function paymentStatusWord(status: string, locale: Locale): string {
  return (PAYMENT_STATUS_WORDS[status] ?? NEUTRAL_STATUS)[locale];
}

/** The provider as the store shows it (Paymob / باي موب...); an unknown code is "Payment provider". */
export function paymentProviderName(code: string, locale: Locale): string {
  return getProviderEntry(code.toLowerCase())?.name[locale] ?? NEUTRAL_PROVIDER[locale];
}

/**
 * The note under a payment event, in words: the reason, then the provider's status and where a confirmation came from. Stored
 * text of the webhook check (`gateway record ...`, `delivery said ...`) is mapped by its start. Nothing is ever printed raw: an
 * unknown reason is "Details recorded", an unknown provider status is a neutral sentence, a plain string or an object with
 * nothing we know has no note.
 */
export function paymentDetailsText(details: unknown, locale: Locale): string | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof d.reason === 'string') {
    const r = d.reason;
    if (PAYMENT_REASON_WORDS[r]) parts.push(PAYMENT_REASON_WORDS[r][locale]);
    else if (r.startsWith('delivery said'))
      parts.push(PAYMENT_EVENT_TYPE_LABELS.webhook_corrected[locale]);
    else if (r.startsWith('gateway record'))
      parts.push(PAYMENT_EVENT_TYPE_LABELS.webhook_confirmed[locale]);
    else parts.push(NEUTRAL_REASON[locale]);
  }
  if (typeof d.providerStatus === 'string') {
    const s = d.providerStatus;
    parts.push(
      PAYMENT_STATUS_WORDS[s]
        ? `${locale === 'ar' ? 'حالة مزوّد الدفع' : 'Provider status'}: ${PAYMENT_STATUS_WORDS[s][locale]}`
        : NEUTRAL_PROVIDER_STATUS[locale]
    );
  }
  if (typeof d.source === 'string' && PAYMENT_SOURCE_WORDS[d.source])
    parts.push(PAYMENT_SOURCE_WORDS[d.source][locale]);
  return parts.length ? parts.join(locale === 'ar' ? '، ' : ', ') : null;
}
