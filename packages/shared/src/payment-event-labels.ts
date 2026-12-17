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
    en: 'Warning: the refund request failed, nothing was refunded',
    ar: 'تحذير: طلب الاسترداد فشل، ومفيش فلوس اترجعت',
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
  gateway: {
    en: "checked against the provider's own record",
    ar: 'اتراجع على سجل مزوّد الدفع نفسه',
  },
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

/**
 * The state of a REFUND (what the provider answers for a refund request: pending / completed / failed). It is a different
 * thing from a payment status: "completed" on a refund is "refunded", never "Paid".
 */
const REFUND_STATUS_WORDS: Record<string, Words> = {
  pending: {
    en: 'The refund was sent; the provider has not confirmed it yet',
    ar: 'الاسترداد اتبعت، ومزوّد الدفع لسه مأكّدوش',
  },
  processing: {
    en: 'The refund is being processed by the provider',
    ar: 'مزوّد الدفع بيعالج الاسترداد',
  },
  completed: { en: 'The refund was completed', ar: 'الاسترداد اتنفّذ' },
  failed: {
    en: 'Warning: the refund failed, nothing was refunded',
    ar: 'تحذير: الاسترداد فشل، ومفيش فلوس اترجعت',
  },
  cancelled: { en: 'The refund was cancelled', ar: 'الاسترداد اتلغى' },
};

/** Why a provider message was recorded but not applied (`details.ignored`). */
const IGNORED_WORDS: Record<string, Words> = {
  would_downgrade_captured_payment: {
    en: "Not applied: the provider's message would have moved a paid payment back to an earlier status",
    ar: 'مااتطبّقش: رسالة مزوّد الدفع كانت هترجّع دفعة مدفوعة لحالة أقدم',
  },
  late_capture_already_held: {
    en: 'Not applied: a late payment through an old link is already recorded and held',
    ar: 'مااتطبّقش: الدفعة المتأخرة من اللينك القديم متسجّلة ومتحفّظ عليها قبل كده',
  },
  closed_by_cash_switch: {
    en: 'Not applied: this online payment was closed when the order switched to cash on delivery',
    ar: 'مااتطبّقش: الدفعة الأونلاين دي اتقفلت لما الطلب اتحوّل للدفع عند الاستلام',
  },
  late_capture_refund_not_completed: {
    en: 'Not applied: the refund of the late payment is not completed yet',
    ar: 'مااتطبّقش: استرداد الدفعة المتأخرة لسه ما اكتملش',
  },
  late_capture_refund_seen: {
    en: 'Not applied: a refund notice for the late payment was seen; the order was not changed',
    ar: 'مااتطبّقش: وصل إشعار استرداد للدفعة المتأخرة، والطلب ماتغيّرش',
  },
};

const FLAVOUR_WORDS: Record<string, Words> = {
  refund: { en: 'Refund notice', ar: 'إشعار استرداد' },
};

// The recorded amounts (integer minor units) with their currency key, in words. `currencyKey` is the stored currency of that
// amount: it is shown next to it, so 50 USD never reads as a plain 50.00 beside EGP figures.
const AMOUNT_FIELDS: Array<{ key: string; label: Words; currencyKey?: string }> = [
  {
    key: 'expectedFils',
    label: { en: 'Expected', ar: 'المتوقع' },
    currencyKey: 'expectedCurrency',
  },
  { key: 'paidAmountFils', label: { en: 'Paid', ar: 'اللي اتدفع' }, currencyKey: 'paidCurrency' },
  { key: 'paidAmount', label: { en: 'Paid', ar: 'اللي اتدفع' }, currencyKey: 'paidCurrency' },
  { key: 'chargedMinor', label: { en: 'Charged', ar: 'المدفوع' } },
  { key: 'settledMinor', label: { en: 'Refunds reported', ar: 'الاستردادات المبلّغ بيها' } },
  { key: 'refundedMinor', label: { en: 'Refunded', ar: 'المسترد' } },
  { key: 'refundedTotalMinor', label: { en: 'Refunded in total', ar: 'إجمالي المسترد' } },
  { key: 'refundedAmount', label: { en: 'Refunded so far', ar: 'المسترد لحد دلوقتي' } },
  { key: 'overMinor', label: { en: 'Over by', ar: 'الزيادة' } },
  { key: 'lateCaptureMinor', label: { en: 'Late payment', ar: 'الدفعة المتأخرة' } },
  { key: 'eventMinor', label: { en: 'This notice', ar: 'الإشعار ده' } },
  {
    key: 'reportedAmount',
    label: { en: 'Reported by the provider', ar: 'المبلّغ بيه من المزوّد' },
  },
  { key: 'amount', label: { en: 'Amount', ar: 'المبلغ' }, currencyKey: 'currency' },
  { key: 'amountMinor', label: { en: 'Amount', ar: 'المبلغ' }, currencyKey: 'currency' },
  { key: 'planned', label: { en: 'Planned', ar: 'المخطط' } },
  { key: 'credited', label: { en: 'Credited', ar: 'اللي اتضاف' } },
  { key: 'wanted', label: { en: 'Wanted', ar: 'المطلوب' } },
  { key: 'posted', label: { en: 'Booked', ar: 'اللي اتسجّل' } },
  { key: 'short', label: { en: 'Short by', ar: 'الناقص' } },
];

/**
 * Details no merchant should read, by key, each with its reason. Everything else a writer stores is worded or shown in the
 * technical line, so nothing recorded can disappear (tests/unit/payment-event-labels.test.ts walks every key the writers store).
 */
// pq-allow(unused-export): the short list the guard test checks (every entry needs a reason)
export const PAYMENT_DETAILS_HIDDEN: Record<string, string> = {
  reconciledBy: 'personal data: the id of the staff member who settled it by hand',
  matchedBy: 'personal data: the id of the staff member who matched the refund',
};

const joinWords = (locale: Locale, parts: string[]) => parts.join(locale === 'ar' ? '، ' : ', ');

function shown(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

/** Is `providerStatus` the state of a refund (a refund event, a manual refund status check, a refund notice)? */
function isRefundContext(eventType: string, d: Record<string, unknown>): boolean {
  return (
    eventType === 'refund' ||
    eventType.startsWith('refund_') ||
    d.reason === 'manual_refund_status_refresh' ||
    d.flavour === 'refund'
  );
}

/**
 * The whole explanation of a payment event's `details`: a note in words, and a small technical line for staff. Every key the
 * writers store is either worded into the note or its key and value go into the technical line (a code with no words, a
 * sentence the label already says, a bare id). Only `PAYMENT_DETAILS_HIDDEN` keys are left out, each with a reason.
 */
function explain(
  eventType: string,
  details: unknown,
  locale: Locale
): { note: string | null; technical: string | null } {
  const note: string[] = [];
  const tech: string[] = [];
  if (eventType && !PAYMENT_EVENT_TYPE_LABELS[eventType]) tech.push(`event: ${eventType}`);
  if (details === null || details === undefined || details === '') return finish();
  if (typeof details !== 'object' || Array.isArray(details)) {
    tech.push(`details: ${shown(details)}`);
    return finish();
  }
  const d = details as Record<string, unknown>;
  const used = new Set<string>();
  const take = (k: string) => {
    used.add(k);
    return d[k];
  };
  const refundCtx = isRefundContext(eventType, d);

  if ('reason' in d) {
    const r = take('reason');
    if (typeof r === 'string' && r.trim()) {
      if (PAYMENT_REASON_WORDS[r]) note.push(PAYMENT_REASON_WORDS[r][locale]);
      else if (PERSON_REASON_EVENTS.has(eventType)) note.push(r.trim());
      else {
        // the webhook check's sentences (`delivery said ...`, `gateway record ...`) say more than the event label: kept in full
        if (!/^(delivery said|gateway record)/.test(r)) note.push(NEUTRAL_REASON[locale]);
        tech.push(`reason: ${r}`);
      }
    } else if (r !== null && r !== undefined && r !== '') tech.push(`reason: ${shown(r)}`);
  }
  for (const key of ['providerStatus', 'refundStatus'] as const) {
    if (!(key in d)) continue;
    const s = take(key);
    if (typeof s !== 'string' || !s) {
      if (s !== null && s !== undefined && s !== '') tech.push(`${key}: ${shown(s)}`);
      continue;
    }
    const refundWords = REFUND_STATUS_WORDS[s];
    if (key === 'refundStatus' || refundCtx) {
      if (refundWords) note.push(refundWords[locale]);
      else {
        note.push(NEUTRAL_PROVIDER_STATUS[locale]);
        tech.push(`${key === 'refundStatus' ? 'refund status' : 'provider status'}: ${s}`);
      }
    } else if (PAYMENT_STATUS_WORDS[s])
      note.push(
        `${locale === 'ar' ? 'حالة مزوّد الدفع' : 'Provider status'}: ${PAYMENT_STATUS_WORDS[s][locale]}`
      );
    else {
      note.push(NEUTRAL_PROVIDER_STATUS[locale]);
      tech.push(`provider status: ${s}`);
    }
  }
  for (const [key, table] of [
    ['ignored', IGNORED_WORDS],
    ['flavour', FLAVOUR_WORDS],
    ['source', PAYMENT_SOURCE_WORDS],
  ] as const) {
    if (!(key in d)) continue;
    const v = take(key);
    if (typeof v === 'string' && table[v]) note.push(table[v][locale]);
    else if (v !== null && v !== undefined && v !== '') tech.push(`${key}: ${shown(v)}`);
  }
  // amounts, with the currency they were stored in
  const amounts: string[] = [];
  for (const f of AMOUNT_FIELDS) {
    const v = d[f.key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    used.add(f.key);
    const cur = f.currencyKey ? d[f.currencyKey] : undefined;
    const code = typeof cur === 'string' && cur.trim() ? cur.trim().toUpperCase() : null;
    if (code && f.currencyKey) used.add(f.currencyKey);
    amounts.push(
      `${f.label[locale]}: ${minorToDecimalString(v, code ?? undefined)}${code ? ` ${code}` : ''}`
    );
  }
  if (amounts.length) note.push(joinWords(locale, amounts));
  // everything else a writer stored: its key and value, for staff
  for (const [k, v] of Object.entries(d)) {
    if (used.has(k) || k in PAYMENT_DETAILS_HIDDEN) continue;
    if (v === null || v === undefined || v === '') continue;
    tech.push(`${k}: ${shown(v)}`);
  }
  return finish();

  function finish() {
    return {
      note: note.length ? joinWords(locale, note) : null,
      technical: tech.length
        ? `${locale === 'ar' ? 'للمتابعة الفنية' : 'Technical'}: ${tech.join(' · ')}`
        : null,
    };
  }
}

/** The note under a payment event, in words (reasons, statuses, amounts with their currency); see `explain`. */
export function paymentDetailsText(
  details: unknown,
  locale: Locale,
  eventType?: string
): string | null {
  return explain(eventType ?? '', details, locale).note;
}

/**
 * The small technical line for staff under the note: the raw code of anything with no words, and the key and value of every
 * recorded detail the note does not word. The neutral sentence stays the main text. Null when the note says it all.
 */
export function paymentTechnicalLine(
  eventType: string,
  details: unknown,
  locale: Locale
): string | null {
  return explain(eventType, details, locale).technical;
}
