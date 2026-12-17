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
import { minorToDecimalString } from './region';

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
  // written by the store's Durable Object money layer (packages/repo/src/do); the amounts are kept in the note
  refund_exceeds_charge: {
    en: 'Warning: the provider reports refunds above what was charged (recorded in full)',
    ar: 'تحذير: مزوّد الدفع بلّغ باستردادات أكتر من المبلغ المدفوع (اتسجّلت بالكامل)',
  },
  refund_over_reconciled: {
    en: 'Warning: the refunds recorded for this order are above what was charged',
    ar: 'تحذير: الاستردادات المسجّلة على الطلب أكتر من المبلغ المدفوع',
  },
  late_capture_refunded: {
    en: 'A late payment, taken after the order switched to cash, was refunded',
    ar: 'دفعة متأخرة اتسحبت بعد ما الطلب اتحوّل للدفع عند الاستلام، واترجّعت',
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
    en: 'Warning: the provider reported a paid amount different from the expected one; check the payment before fulfilling',
    ar: 'تحذير: مزوّد الدفع بلّغ بمبلغ مدفوع مختلف عن المتوقع، راجع الدفعة قبل التجهيز',
  },
  paid_amount_missing: {
    en: 'Warning: the provider reported a payment without stating the amount; check the payment before fulfilling',
    ar: 'تحذير: مزوّد الدفع بلّغ بدفعة من غير ما يذكر المبلغ، راجع الدفعة قبل التجهيز',
  },
  paid_currency_mismatch: {
    en: "Warning: the provider reported a payment in a currency other than the order's; check the payment before fulfilling",
    ar: 'تحذير: مزوّد الدفع بلّغ بدفعة بعملة غير عملة الطلب، راجع الدفعة قبل التجهيز',
  },
  late_capture_after_cash: {
    en: 'Warning: the customer paid through an old payment link after the order was switched to cash on delivery. The order was not marked paid again: refund the customer or cancel the cash collection',
    ar: 'تحذير: العميل دفع من لينك دفع قديم بعد ما الطلب اتحوّل للدفع عند الاستلام. الطلب متعلّمش مدفوع تاني: رجّع الفلوس للعميل أو الغي تحصيل الكاش',
  },
  switched_to_cash: {
    en: 'The order was switched to cash on delivery; the online payment was closed',
    ar: 'الطلب اتحوّل للدفع عند الاستلام واتقفلت الدفعة الأونلاين',
  },
  confirmed_by_status_only: {
    en: "Payment confirmed from the provider's status only; the amount was not stated",
    ar: 'الدفعة اتأكدت من حالة مزوّد الدفع بس، من غير ذكر المبلغ',
  },
  amount_verified_by_webhook: {
    en: "The paid amount was verified from the provider's message",
    ar: 'المبلغ المدفوع اتأكد من رسالة مزوّد الدفع',
  },
  absorbed_under_a_different_refund_id: {
    en: "The provider's refund notice was matched to an earlier request made under a different refund id",
    ar: 'إشعار الاسترداد من المزوّد اتطابق مع طلب سابق اتعمل برقم استرداد مختلف',
  },
  refund_journal_clamped: {
    en: 'Warning: part of a refund could not be booked in the accounts; it needs a human check',
    ar: 'تحذير: جزء من الاسترداد معرفناش نسجّله في الحسابات، ومحتاج مراجعة',
  },
  provider_unavailable: {
    en: 'Warning: the payment provider could not be reached, so the refund was not sent',
    ar: 'تحذير: معرفناش نوصل لمزوّد الدفع، فالاسترداد متبعتش',
  },
  provider_rejected: {
    en: 'Warning: the payment provider refused the refund',
    ar: 'تحذير: مزوّد الدفع رفض الاسترداد',
  },
  completed_payment_on_cancelled_order: {
    en: 'Warning: a payment was completed on an order that was cancelled; refund the customer or restore the order',
    ar: 'تحذير: فيه دفعة اتكمّلت على طلب ملغي، رجّع الفلوس للعميل أو استرجع الطلب',
  },
  wallet_giveback_trimmed: {
    en: "A wallet give-back was cut because this order's refunds already reach what the customer paid",
    ar: 'رصيد المحفظة المرجّع اتقصّ لأن استردادات الطلب وصلت لحد اللي العميل دفعه',
  },
  cod_collected_per_courier_statement: {
    en: "Cash on delivery marked collected from the courier's statement",
    ar: 'الدفع عند الاستلام اتعلّم متحصّل من كشف شركة الشحن',
  },
  claim_without_amount: {
    en: 'The refund was not sent: the request carried no amount',
    ar: 'الاسترداد متبعتش: الطلب كان من غير مبلغ',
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

/** Event types whose `details.reason` is text a person typed (the refund request), shown as typed. */
const PERSON_REASON_EVENTS = new Set(['refund', 'refund_initiated']);

// The recorded amounts (integer piasters) on the over-refund, late-payment and refund-booking events, in words.
const AMOUNT_FIELDS: Array<{ key: string; label: Words }> = [
  { key: 'chargedMinor', label: { en: 'Charged', ar: 'المدفوع' } },
  { key: 'settledMinor', label: { en: 'Refunds reported', ar: 'الاستردادات المبلّغ بيها' } },
  { key: 'refundedMinor', label: { en: 'Refunded', ar: 'المسترد' } },
  { key: 'overMinor', label: { en: 'Over by', ar: 'الزيادة' } },
  { key: 'lateCaptureMinor', label: { en: 'Late payment', ar: 'الدفعة المتأخرة' } },
  { key: 'paidAmountFils', label: { en: 'Paid', ar: 'اللي اتدفع' } },
  { key: 'wanted', label: { en: 'Wanted', ar: 'المطلوب' } },
  { key: 'posted', label: { en: 'Booked', ar: 'اللي اتسجّل' } },
  { key: 'short', label: { en: 'Short by', ar: 'الناقص' } },
];

function amountsText(d: Record<string, unknown>, locale: Locale): string | null {
  const parts = AMOUNT_FIELDS.filter(
    f => typeof d[f.key] === 'number' && Number.isFinite(d[f.key])
  ).map(f => `${f.label[locale]}: ${minorToDecimalString(d[f.key] as number)}`);
  return parts.length ? parts.join(locale === 'ar' ? '، ' : ', ') : null;
}

/**
 * The note under a payment event, in words: the reason, the recorded amounts, then the provider's status and where a
 * confirmation came from. Stored text of the webhook check (`gateway record ...`, `delivery said ...`) adds nothing beyond the
 * event's own label, so it has no note. A reason a person typed (on `refund` / `refund_initiated`) is shown as typed. Every other
 * unknown reason is "Details recorded" here; `paymentTechnicalLine` carries the code itself for staff.
 */
export function paymentDetailsText(
  details: unknown,
  locale: Locale,
  eventType?: string
): string | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof d.reason === 'string' && d.reason.trim()) {
    const r = d.reason;
    if (PAYMENT_REASON_WORDS[r]) parts.push(PAYMENT_REASON_WORDS[r][locale]);
    else if (r.startsWith('delivery said') || r.startsWith('gateway record')) {
      // the event label already says it
    } else if (eventType && PERSON_REASON_EVENTS.has(eventType)) parts.push(r.trim());
    else parts.push(NEUTRAL_REASON[locale]);
  }
  const amounts = amountsText(d, locale);
  if (amounts) parts.push(amounts);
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

/**
 * A small technical line for staff, only when a code has no words: the raw event type, reason or provider status. The neutral
 * sentence stays the main text; this keeps the fact, so nothing recorded is ever lost. Null when every code is known.
 */
export function paymentTechnicalLine(
  eventType: string,
  details: unknown,
  locale: Locale
): string | null {
  const codes: string[] = [];
  if (!PAYMENT_EVENT_TYPE_LABELS[eventType]) codes.push(`event: ${eventType}`);
  if (details && typeof details === 'object') {
    const d = details as Record<string, unknown>;
    if (
      typeof d.reason === 'string' &&
      d.reason.trim() &&
      !PAYMENT_REASON_WORDS[d.reason] &&
      !/^(delivery said|gateway record)/.test(d.reason) &&
      !PERSON_REASON_EVENTS.has(eventType)
    )
      codes.push(`reason: ${d.reason}`);
    if (typeof d.providerStatus === 'string' && !PAYMENT_STATUS_WORDS[d.providerStatus])
      codes.push(`provider status: ${d.providerStatus}`);
  }
  return codes.length
    ? `${locale === 'ar' ? 'للمتابعة الفنية' : 'Technical'}: ${codes.join(' · ')}`
    : null;
}
