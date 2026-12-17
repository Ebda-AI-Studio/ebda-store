/**
 * The words for the payment events on a MERCHANT's order page. Design: docs/plans/2026-12-17-payment-event-words.md.
 *
 * Truth rules (tests/unit/payment-event-words.test.ts enforces them over every event the writers produce):
 *  - An event is worded from what it STORED (its own event type, from / to status, `details` markers), never from the payment row as it
 *    is today and never from the provider's status or a paid amount in the message.
 *  - "Paid" and "Refunded" appear only in a sentence whose row the event's own record proves (a stored `to` of completed / refunded).
 *    Everything else says "message", "request" or "not confirmed".
 *  - An amount names its kind in the sentence ("Expected amount", "Amount in the message", "Amount requested").
 *  - A combination no row covers is "Not confirmed. Check the order status." The recorded keys stay under "Technical details".
 */
import { getProviderEntry } from './providers/catalog';
import { minorToDecimalString } from './region';

type Words = { en: string; ar: string };
type Locale = 'en' | 'ar';

const w = (en: string, ar: string): Words => ({ en, ar });

/** The headline sentence of every row. Keys are what `classifyPaymentEvent` returns. */
// pq-allow(unused-export): the table the guard test walks; the page reads it through explainPaymentEvent
export const PAYMENT_EVENT_ROWS: Record<string, Words> = {
  created: w('Payment created', 'الدفعة اتعملت'),
  status_moved: w('Payment status changed', 'حالة الدفعة اتغيّرت'),
  received: w('Payment received and recorded', 'الدفعة وصلت واتسجّلت'),
  received_status_only: w(
    "Payment recorded from the provider's status. The amount was not stated",
    'الدفعة اتسجّلت من حالة المزوّد. المبلغ ما اتذكرش'
  ),
  attempt_failed: w('This payment attempt did not go through', 'محاولة الدفع دي ماتمّتش'),
  message_no_change: w(
    'Message received from the provider. Nothing changed',
    'وصلت رسالة من المزوّد. ومفيش تغيير'
  ),
  held_amount: w(
    'Not confirmed: the amount in the message differs from the order. Check the order before shipping',
    'مش متأكد: المبلغ في الرسالة مختلف عن الطلب. راجع الطلب قبل الشحن'
  ),
  held_amount_missing: w(
    'Not confirmed: the message did not state an amount. Check the order before shipping',
    'مش متأكد: الرسالة ما ذكرتش مبلغ. راجع الطلب قبل الشحن'
  ),
  held_currency: w(
    'Not confirmed: the message is in another currency. Check the order before shipping',
    'مش متأكد: الرسالة بعملة تانية. راجع الطلب قبل الشحن'
  ),
  held_stays_held: w(
    'Still not confirmed: a status check that stated no amount does not change that. Check the amount at the provider before shipping',
    'لسه مش متأكد: فحص الحالة ما ذكرش مبلغ، فده ما غيّرش حاجة. راجع المبلغ عند المزوّد قبل الشحن'
  ),
  held_failed_check: w(
    'Still not confirmed: a status check now says this payment attempt did not go through, but the amount in the earlier message is kept. Check the payment at the provider before cancelling or shipping',
    'لسه مش متأكد: فحص الحالة بيقول إن محاولة الدفع دي ماتمّتش، بس المبلغ في الرسالة اللي قبلها متسجّل. راجع الدفع عند المزوّد قبل الإلغاء أو الشحن'
  ),
  received_status_stated: w(
    'Payment recorded: a status check stated the amount and it matches the order',
    'الدفعة اتسجّلت: فحص الحالة ذكر المبلغ وهو مطابق للطلب'
  ),
  late_capture_held: w(
    'A payment came in through an old link after the order moved to cash. The order was not marked paid again. Check whether it was already refunded before you refund the customer or cancel the cash collection',
    'وصلت دفعة من لينك قديم بعد ما الطلب اتحوّل للدفع عند الاستلام. الطلب ما اتعلّمش مدفوع تاني. شوف لو اترجّعت قبل كده قبل ما ترجّعها للعميل أو تلغي التحصيل'
  ),
  late_capture_refunded: w(
    'A late payment, taken after the order moved to cash, was refunded',
    'دفعة متأخرة وصلت بعد التحويل للدفع عند الاستلام، واترجّعت'
  ),
  paid_on_closed_order: w(
    'Not applied: the provider reports a payment on an order that is cancelled or closed. Check the order',
    'ما اتطبّقش: المزوّد بيقول إن فيه دفعة على طلب ملغي أو مقفول. راجع الطلب'
  ),
  ignored_downgrade: w(
    'Message received. Nothing changed: it would have moved a paid payment back to an earlier status',
    'وصلت رسالة. ومفيش تغيير: كانت هترجّع دفعة مدفوعة لحالة أقدم'
  ),
  ignored_late_held: w(
    'Message received. Nothing changed: a late payment is already recorded',
    'وصلت رسالة. ومفيش تغيير: الدفعة المتأخرة متسجّلة قبل كده'
  ),
  ignored_cash_switch: w(
    'Message received. Nothing changed: the online payment was closed when the order moved to cash',
    'وصلت رسالة. ومفيش تغيير: الدفعة الأونلاين اتقفلت لما الطلب اتحوّل للدفع عند الاستلام'
  ),
  ignored_late_refund: w(
    "Message received. Nothing changed: it is about the late payment's refund",
    'وصلت رسالة. ومفيش تغيير: بخصوص استرداد الدفعة المتأخرة'
  ),
  refund_notice_booked: w('Refund recorded', 'الاسترداد اتسجّل'),
  refund_notice_matched: w(
    'Refund notice matched a refund request already made',
    'إشعار الاسترداد طابق طلب استرداد اتعمل قبل كده'
  ),
  refund_notice_unmatched: w(
    'The provider reports a refund that was not matched to a request. Check it',
    'المزوّد بيقول إن فيه استرداد ما اتطابقش مع طلب. راجعه'
  ),
  refund_notice_failed: w(
    'Warning: the provider reports the refund failed',
    'تحذير: المزوّد بيقول إن الاسترداد فشل'
  ),
  refund_notice_pending: w(
    'The provider reports the refund is still pending',
    'المزوّد بيقول إن الاسترداد لسه معلّق'
  ),
  refund_checked: w(
    'The store checked the refund with the provider',
    'المتجر راجع الاسترداد مع المزوّد'
  ),
  checked_paid: w(
    "The provider's record shows the payment went through. Recorded",
    'سجل المزوّد بيقول إن الدفع تمّ. اتسجّل'
  ),
  checked_failed: w(
    "The provider's record shows this payment attempt did not go through",
    'سجل المزوّد بيقول إن محاولة الدفع دي ماتمّتش'
  ),
  confirmed_match: w(
    "Message checked against the provider's own record. It matches",
    'الرسالة اتراجعت على سجل المزوّد نفسه. وبتطابقه'
  ),
  confirmed_corrected: w(
    "Message differed from the provider's own record. The record was applied",
    'الرسالة اختلفت عن سجل المزوّد نفسه. واتطبّق السجل'
  ),
  store_confirmed_transfer: w(
    'The store confirmed the InstaPay transfer',
    'المتجر أكّد تحويل إنستاباي'
  ),
  instapay_expired: w('The InstaPay confirmation window ended', 'مهلة تأكيد إنستاباي خلصت'),
  receipt_submitted: w(
    'The customer sent a transfer receipt. Not reviewed yet',
    'العميل بعت إيصال التحويل. لسه ما اتراجعش'
  ),
  receipt_rejected: w('The store rejected the transfer receipt', 'المتجر رفض إيصال التحويل'),
  cod_recorded: w(
    'The store recorded the cash on delivery as collected',
    'المتجر سجّل تحصيل الدفع عند الاستلام'
  ),
  switched_to_cash: w(
    'The order moved to cash on delivery. The online payment was closed',
    'الطلب اتحوّل للدفع عند الاستلام. والدفعة الأونلاين اتقفلت'
  ),
  refund_requested: w(
    'Refund requested. The provider has not confirmed it yet',
    'اتطلب استرداد. والمزوّد لسه ما أكّدش'
  ),
  refund_accepted: w('The provider accepted the refund request', 'المزوّد قبل طلب الاسترداد'),
  refund_recorded: w('Refund recorded', 'الاسترداد اتسجّل'),
  refund_store_recorded: w(
    'The store recorded a refund made outside the platform',
    'المتجر سجّل استرداد اتعمل برّه المنصة'
  ),
  refund_failed: w(
    'Warning: nothing was refunded by this request',
    'تحذير: الطلب ده ما رجّعش أي فلوس'
  ),
  refund_unknown: w(
    'Refund outcome unknown. Check with the provider',
    'نتيجة الاسترداد مش معروفة. راجع المزوّد'
  ),
  refund_review: w('Refund needs a human check', 'الاسترداد محتاج مراجعة'),
  refund_absorbed: w(
    "The provider's refund notice matched a refund request already made",
    'إشعار الاسترداد من المزوّد طابق طلب اتعمل قبل كده'
  ),
  refund_over: w(
    'Warning: the refunds are above what was charged',
    'تحذير: الاستردادات أكتر من المبلغ المدفوع'
  ),
  unknown: w('Not confirmed. Check the order status', 'مش متأكد. راجع حالة الطلب'),
};

/** The payment statuses (the `PaymentStatus` enum): what OUR record said when the event was written. */
// pq-allow(unused-export): the table the guard test walks; the page reads it through paymentStatusWord
export const PAYMENT_STATUS_WORDS: Record<string, Words> = {
  pending: w('Pending', 'في الانتظار'),
  processing: w('Processing', 'جاري المعالجة'),
  completed: w('Paid', 'تم الدفع'),
  failed: w('Failed', 'فشلت'),
  cancelled: w('Cancelled', 'ملغية'),
  expired: w('Expired', 'منتهية'),
  refunded: w('Refunded', 'مُستردة'),
  partially_refunded: w('Partly refunded', 'مُستردة جزئيًا'),
  disputed: w('Disputed', 'فيها نزاع'),
  cod_pending: w('Cash on delivery, to collect', 'دفع عند الاستلام، لسه هيتحصّل'),
};

/** What the provider says about a refund (`providerStatus` on a manual refund check): the provider's words, never ours. */
const REFUND_CHECK_WORDS: Record<string, Words> = {
  pending: w('The provider says the refund is pending', 'المزوّد بيقول إن الاسترداد معلّق'),
  completed: w('The provider says the refund is complete', 'المزوّد بيقول إن الاسترداد اكتمل'),
  failed: w(
    'Warning: the provider says the refund failed',
    'تحذير: المزوّد بيقول إن الاسترداد فشل'
  ),
};

/** Extra sentence for a reason on a refund review or a failed refund request. */
const REASON_NOTES: Record<string, Words> = {
  provider_rejected: w('The provider refused the request', 'المزوّد رفض الطلب'),
  provider_unavailable: w('The provider could not be reached', 'ما قدرناش نوصل للمزوّد'),
  claim_without_amount: w('The request had no amount', 'الطلب كان من غير مبلغ'),
  refund_journal_clamped: w(
    'Part of the refund could not be booked in the accounts',
    'جزء من الاسترداد ما اتسجّلش في الحسابات'
  ),
  wallet_giveback_trimmed: w(
    "A wallet give-back was cut because the order's refunds already reach what the customer paid",
    'رصيد المحفظة اتقصّ لأن استردادات الطلب وصلت لحد اللي العميل دفعه'
  ),
  absorbed_under_a_different_refund_id: w(
    'The notice came under a different refund id than the request',
    'الإشعار جه برقم استرداد مختلف عن الطلب'
  ),
  claim_released_after_webhook_reported_it_completed: w(
    'The request was released after a notice said it completed',
    'الطلب اتحرّر بعد إشعار بإنه اكتمل'
  ),
  reconciled_by_merchant: w('Settled by hand by the store', 'المتجر سوّاه بإيده'),
};

const NEUTRAL_PROVIDER: Words = w('Payment provider', 'مزوّد الدفع');

/** The provider as the store shows it (Paymob / باي موب...); an unknown code is "Payment provider". */
export function paymentProviderName(code: string, locale: Locale): string {
  return getProviderEntry(code.toLowerCase())?.name[locale] ?? NEUTRAL_PROVIDER[locale];
}

/** The status chip's word (what our record said at that event). An unknown status is "Other status". */
export function paymentStatusWord(status: string, locale: Locale): string {
  return (PAYMENT_STATUS_WORDS[status] ?? w('Other status', 'حالة أخرى'))[locale];
}
// pq-allow(unused-export): the input type of the exported words functions
export interface PaymentEventInput {
  eventType: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  details?: unknown;
}

const REFUNDED = new Set(['refunded', 'partially_refunded']);
const DEAD = new Set(['failed', 'cancelled', 'expired']);
const IGNORED_ROWS: Record<string, string> = {
  would_downgrade_captured_payment: 'ignored_downgrade',
  late_capture_already_held: 'ignored_late_held',
  closed_by_cash_switch: 'ignored_cash_switch',
  late_capture_refund_not_completed: 'ignored_late_refund',
  late_capture_refund_seen: 'ignored_late_refund',
};
const COD_REASONS = new Set([
  'cod_collected_on_delivery',
  'cod_marked_paid',
  'cod_bulk_marked_paid',
  'cod_collected_per_courier_statement',
]);
/** Event types whose own name is their outcome. */
const TYPE_ROWS: Record<string, string> = {
  webhook_confirmed: 'confirmed_match',
  webhook_corrected: 'confirmed_corrected',
  refund_initiated: 'refund_requested',
  refund_completed: 'refund_accepted',
  refund_failed: 'refund_failed',
  refund_indeterminate: 'refund_unknown',
  refund_reconciled: 'refund_store_recorded',
  refund_webhook_absorbed: 'refund_absorbed',
  refund_reconcile_review: 'refund_review',
  refund_exceeds_charge: 'refund_over',
  refund_over_reconciled: 'refund_over',
  late_capture_refunded: 'late_capture_refunded',
  created: 'created',
};

const obj = (d: unknown): Record<string, unknown> =>
  d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function reasonRow(e: PaymentEventInput, reason: string, d: Record<string, unknown>): string {
  const to = e.toStatus ?? '';
  switch (reason) {
    case 'held_stays_held':
      return 'held_stays_held';
    case 'failed_answer_on_held_payment':
      return 'held_failed_check';
    case 'amount_verified_by_status_poll':
      return to === 'completed' ? 'received_status_stated' : 'unknown';
    case 'paid_amount_mismatch':
      return 'held_amount';
    case 'paid_amount_missing':
      return 'held_amount_missing';
    case 'paid_currency_mismatch':
      return 'held_currency';
    case 'late_capture_after_cash':
      return 'late_capture_held';
    case 'provider_paid_on_terminal_order':
    case 'completed_payment_on_cancelled_order':
      return 'paid_on_closed_order';
    case 'manual_refund_status_refresh':
      return 'refund_checked';
    case 'provider_status_confirmed_paid':
      return to === 'completed' ? 'checked_paid' : 'unknown';
    case 'provider_status_confirmed_failed':
      return DEAD.has(to) ? 'checked_failed' : 'unknown';
    case 'merchant_confirmed_instapay_transfer':
      return 'store_confirmed_transfer';
    case 'instapay_confirmation_window_expired':
      return 'instapay_expired';
    case 'customer_receipt_submitted':
      return 'receipt_submitted';
    case 'merchant_rejected_receipt':
      return 'receipt_rejected';
    case 'switched_to_cash':
      return 'switched_to_cash';
    case 'merchant_recorded_instapay_refund':
    case 'manual_refund_recorded':
      return 'refund_store_recorded';
    default:
      if (COD_REASONS.has(reason)) return to === 'completed' ? 'cod_recorded' : 'unknown';
      void d;
      return 'unknown';
  }
}

function webhookRow(e: PaymentEventInput, d: Record<string, unknown>): string {
  const from = e.fromStatus ?? '';
  const to = e.toStatus ?? '';
  const reason = str(d.reason);
  if (typeof d.ignored === 'string') return IGNORED_ROWS[d.ignored] ?? 'unknown';
  if (d.flavour === 'refund') {
    const s = str(d.refundStatus);
    if (s === 'failed') return 'refund_notice_failed';
    if (s === 'pending') return 'refund_notice_pending';
    if (s !== 'completed') return 'unknown';
    if (to) return 'refund_notice_booked';
    if (d.heldUnaccountedRefund) return 'refund_notice_unmatched';
    if (d.absorbedClaimId) return 'refund_notice_matched';
    return 'unknown';
  }
  if (
    reason &&
    reason !== 'confirmed_by_status_only' &&
    reason !== 'amount_verified_by_webhook' &&
    reason !== 'amount_verified_by_status_poll'
  )
    return reasonRow(e, reason, d);
  if (!to) return 'unknown';
  if (to === from) return 'message_no_change';
  if (to === 'completed')
    return reason === 'confirmed_by_status_only'
      ? 'received_status_only'
      : reason === 'amount_verified_by_status_poll'
        ? 'received_status_stated'
        : 'received';
  if (DEAD.has(to)) return 'attempt_failed';
  return 'status_moved';
}

/** Which row an event is, from what it stored: event type, from / to status and its own `details` markers. */
// pq-allow(unused-export): the table test classifies events directly
export function classifyPaymentEvent(e: PaymentEventInput): string {
  const d = obj(e.details);
  const reason = str(d.reason);
  if (TYPE_ROWS[e.eventType]) return TYPE_ROWS[e.eventType];
  switch (e.eventType) {
    case 'webhook':
    case 'webhook_received':
      return webhookRow(e, d);
    case 'refund':
      if (REFUNDED.has(e.toStatus ?? '')) return 'refund_recorded';
      if (reason === 'merchant_recorded_instapay_refund' || reason === 'manual_refund_recorded')
        return 'refund_store_recorded';
      return 'refund_requested';
    case 'status_change':
    case 'admin_action':
    case 'reconciliation':
      if (reason) return reasonRow(e, reason, d);
      if (e.eventType === 'status_change' && e.toStatus && e.toStatus !== e.fromStatus)
        return 'status_moved';
      return 'unknown';
    default:
      return 'unknown';
  }
}

// The recorded amounts (integer minor units) by KIND. The sentence names the kind, never a bare number.
const AMOUNT_KINDS: Array<{ key: string; label: Words; currencyKey?: string }> = [
  {
    key: 'expectedFils',
    label: w('Expected amount', 'المبلغ المتوقع'),
    currencyKey: 'expectedCurrency',
  },
  {
    key: 'recordedPaidFils',
    label: w('Amount in the earlier message', 'المبلغ في الرسالة اللي قبلها'),
  },
  {
    key: 'paidAmountFils',
    label: w('Amount in the message', 'المبلغ في الرسالة'),
    currencyKey: 'paidCurrency',
  },
  {
    key: 'paidAmount',
    label: w('Amount in the message', 'المبلغ في الرسالة'),
    currencyKey: 'paidCurrency',
  },
  { key: 'reportedAmount', label: w('Amount in the message', 'المبلغ في الرسالة') },
  { key: 'eventMinor', label: w('Amount in the message', 'المبلغ في الرسالة') },
  {
    key: 'lateCaptureMinor',
    label: w('Late payment in the message', 'الدفعة المتأخرة في الرسالة'),
  },
  {
    key: 'settledMinor',
    label: w('Refunds reported in the message', 'الاستردادات المبلّغ بيها في الرسالة'),
  },
  { key: 'chargedMinor', label: w('Amount charged', 'المبلغ المدفوع') },
  { key: 'refundedMinor', label: w('Amount refunded (recorded)', 'المبلغ المسترد (المسجّل)') },
  { key: 'refundedTotalMinor', label: w('Total refunded (recorded)', 'إجمالي المسترد (المسجّل)') },
  { key: 'refundedAmount', label: w('Total refunded (our record)', 'إجمالي المسترد (سجلنا)') },
  { key: 'overMinor', label: w('Over by', 'الزيادة') },
  { key: 'planned', label: w('Planned', 'المخطط') },
  { key: 'credited', label: w('Credited', 'اللي اتضاف') },
  { key: 'wanted', label: w('Wanted', 'المطلوب') },
  { key: 'posted', label: w('Booked in the accounts', 'اللي اتسجّل في الحسابات') },
  { key: 'short', label: w('Short by', 'الناقص') },
];

/** `amount` / `amountMinor` mean different things on different events: the kind follows the row. */
function bareAmountLabel(row: string, key: string): Words {
  if (row === 'created' || row === 'store_confirmed_transfer')
    return w('Expected amount', 'المبلغ المتوقع');
  if (row === 'refund_store_recorded')
    return w('Amount the store recorded', 'المبلغ اللي المتجر سجّله');
  if (row === 'refund_notice_matched' || row === 'refund_absorbed')
    return w('Amount in the message', 'المبلغ في الرسالة');
  void key;
  return w('Amount requested', 'المبلغ المطلوب');
}

/** Details no merchant should read, by key, each with its reason; every other key is shown under "Technical details". */
// pq-allow(unused-export): the short list the guard test checks (every entry needs a reason)
export const PAYMENT_DETAILS_HIDDEN: Record<string, string> = {
  reconciledBy: 'personal data: the id of the staff member who settled it by hand',
  matchedBy: 'personal data: the id of the staff member who matched the refund',
};

const PERSON_REASON_ROWS = new Set(['refund_requested', 'refund_recorded']);

// pq-allow(unused-export): the return type of explainPaymentEvent
export interface ExplainedPaymentEvent {
  row: string;
  headline: string;
  /** Sentences under the headline: the reason note, the amounts (each with its kind), a reason the staff typed. */
  notes: string[];
  /** Every other recorded key and value, for the closed "Technical details" block. */
  technical: Array<[string, string]>;
}

const shown = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : JSON.stringify(v);

/** Everything the page says about one event, from what the event stored. */
export function explainPaymentEvent(e: PaymentEventInput, locale: Locale): ExplainedPaymentEvent {
  const row = classifyPaymentEvent(e);
  const d = obj(e.details);
  const notes: string[] = [];
  const technical: Array<[string, string]> = [];
  const used = new Set<string>();
  const take = (k: string) => {
    used.add(k);
    return d[k];
  };
  let headline = PAYMENT_EVENT_ROWS[row][locale];

  // a reason: our own code gets its note, a person's typed text is shown as typed (refund request events only)
  if ('reason' in d) {
    const r = take('reason');
    if (typeof r === 'string' && r.trim()) {
      if (REASON_NOTES[r]) notes.push(REASON_NOTES[r][locale]);
      else if (PERSON_REASON_ROWS.has(row) && e.eventType !== 'refund_failed') notes.push(r.trim());
      else if (!ROW_REASONS.has(r)) technical.push(['reason', r]);
    } else if (r !== null && r !== undefined && r !== '') technical.push(['reason', shown(r)]);
  }
  // what the provider said about a refund check: the provider's words, labelled as the provider's
  if (row === 'refund_checked' && typeof d.providerStatus === 'string') {
    used.add('providerStatus');
    const s = REFUND_CHECK_WORDS[d.providerStatus];
    if (s) headline = `${headline}. ${s[locale]}`;
    else technical.push(['providerStatus', d.providerStatus]);
  }
  if (typeof d.ignored === 'string' && IGNORED_ROWS[d.ignored]) used.add('ignored');
  if (d.flavour === 'refund' && row.startsWith('refund_notice')) used.add('flavour');
  if (row.startsWith('refund_notice') && typeof d.refundStatus === 'string')
    used.add('refundStatus');

  const amounts: string[] = [];
  const addAmount = (label: Words, v: unknown, cur: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    const code = typeof cur === 'string' && cur.trim() ? cur.trim().toUpperCase() : null;
    amounts.push(
      `${label[locale]}: ${minorToDecimalString(v, code ?? undefined)}${code ? ` ${code}` : ''}`
    );
  };
  for (const a of AMOUNT_KINDS) {
    if (typeof d[a.key] !== 'number') continue;
    addAmount(a.label, d[a.key], a.currencyKey ? d[a.currencyKey] : undefined);
    used.add(a.key);
    if (a.currencyKey && typeof d[a.currencyKey] === 'string') used.add(a.currencyKey);
  }
  for (const k of ['amount', 'amountMinor']) {
    if (typeof d[k] !== 'number') continue;
    addAmount(bareAmountLabel(row, k), d[k], d.currency);
    used.add(k);
    if (typeof d.currency === 'string') used.add('currency');
  }
  if (amounts.length) notes.push(amounts.join(locale === 'ar' ? '، ' : ', '));

  for (const [k, v] of Object.entries(d)) {
    if (used.has(k) || k in PAYMENT_DETAILS_HIDDEN) continue;
    if (v === null || v === undefined || v === '') continue;
    technical.push([k, shown(v)]);
  }
  if (typeof e.details === 'string' && e.details) technical.push(['details', e.details]);
  if (row === 'unknown' && e.eventType) technical.unshift(['event', e.eventType]);
  return { row, headline, notes, technical };
}

/** Reasons a row already says in its headline: they need no technical line. */
const ROW_REASONS = new Set([
  'paid_amount_mismatch',
  'paid_amount_missing',
  'paid_currency_mismatch',
  'late_capture_after_cash',
  'provider_paid_on_terminal_order',
  'completed_payment_on_cancelled_order',
  'manual_refund_status_refresh',
  'provider_status_confirmed_paid',
  'provider_status_confirmed_failed',
  'merchant_confirmed_instapay_transfer',
  'instapay_confirmation_window_expired',
  'customer_receipt_submitted',
  'merchant_rejected_receipt',
  'switched_to_cash',
  'merchant_recorded_instapay_refund',
  'manual_refund_recorded',
  'confirmed_by_status_only',
  'amount_verified_by_webhook',
  'amount_verified_by_status_poll',
  'held_stays_held',
  'failed_answer_on_held_payment',
  ...COD_REASONS,
]);
