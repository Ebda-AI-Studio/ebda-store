import { COD_VOIDED_CASH_ALERT, COD_VOIDED_CASH_ALERT_AR } from './cod-voided';

/**
 * The words for the payment events on a MERCHANT's order page. Design: docs/plans/2026-12-17-payment-event-words.md.
 *
 * Truth rules (apps/api/workers-do/payment-event-words-1217.test.ts drives the real writers on a real StoreDO and asserts every stored
 * event against ONE row; tests/unit/payment-event-words.test.ts keeps hand-made events only for old shapes):
 *  - An event is worded from what it STORED (its own event type, from / to status, `details` markers), never from the payment row as it
 *    is today and never from the provider's status or a paid amount reported.
 *  - RULE ORDER: markers and reasons first (held, unaccounted, absorbed, ignored, known reason codes), then the status movement, equality
 *    last. A from / to pair alone never proves that something was booked. When two rules could match, the more careful sentence wins.
 *  - "Paid" and "Refunded" appear only in a row the event's own record proves; a held, declined, pending or unmatched event is never
 *    "success" (tone `warning` or `neutral`).
 *  - An amount names its kind in the sentence ("Expected amount", "Amount reported", "Amount requested").
 *  - A combination no row covers is "Not confirmed. Check the order status.", its details open.
 */
import { getProviderEntry } from './providers/catalog';
import { formatMoney } from './region';

type Words = { en: string; ar: string };
type Locale = 'en' | 'ar';

const w = (en: string, ar: string): Words => ({ en, ar });

/** The headline sentence of every row. Keys are what `classifyPaymentEvent` returns. */
// pq-allow(unused-export): the table the guard tests walk; the page reads it through explainPaymentEvent
export const PAYMENT_EVENT_ROWS: Record<string, Words> = {
  created: w('Payment created', 'الدفعة اتعملت'),
  status_moved: w('Payment status changed', 'حالة الدفعة اتغيّرت'),
  received: w('Payment received and recorded', 'الدفعة وصلت واتسجّلت'),
  received_status_only: w(
    "Payment recorded from the provider's status. The amount was not stated",
    'الدفعة اتسجّلت من حالة شركة الدفع. المبلغ ما اتذكرش'
  ),
  received_status_stated: w(
    "Payment recorded from the provider's status answer, which stated the amount",
    'الدفعة اتسجّلت من رد حالة شركة الدفع، وفيه المبلغ'
  ),
  amount_verified: w(
    'The amount is now confirmed: a signed notice stated the amount and it matches the order. Nothing else changed',
    'المبلغ اتأكّد: إشعار موقّع ذكر المبلغ وهو مطابق للطلب. ومفيش حاجة تانية اتغيّرت'
  ),
  attempt_failed: w('This payment attempt did not go through', 'محاولة الدفع دي ماتمّتش'),
  message_no_change: w(
    'Report received from the provider. Nothing changed',
    'وصل بلاغ من شركة الدفع. ومفيش تغيير'
  ),
  held_amount: w(
    'Not confirmed: the amount reported differs from the order. Check the order before shipping',
    'الدفعة لسه مش مؤكدة: المبلغ المبلّغ عنه مختلف عن الطلب. راجع الطلب قبل الشحن'
  ),
  held_amount_missing: w(
    'Not confirmed: the report did not state an amount. Check the order before shipping',
    'الدفعة لسه مش مؤكدة: البلاغ ما ذكرش مبلغ. راجع الطلب قبل الشحن'
  ),
  held_currency: w(
    'Not confirmed: the report is in another currency. Check the order before shipping',
    'الدفعة لسه مش مؤكدة: البلاغ بعملة تانية. راجع الطلب قبل الشحن'
  ),
  held_stays_held: w(
    'Still not confirmed: a status check that stated no amount does not change that. Check the amount at the provider before shipping',
    'الدفعة لسه مش مؤكدة: فحص الحالة ما ذكرش مبلغ، فده ما غيّرش حاجة. راجع المبلغ عند شركة الدفع قبل الشحن'
  ),
  held_failed_check: w(
    'Still not confirmed: a status check now says this payment attempt did not go through, but the amount reported earlier is kept. Check the payment at the provider before cancelling or shipping',
    'الدفعة لسه مش مؤكدة: فحص الحالة بيقول إن محاولة الدفع دي ماتمّتش، بس المبلغ المبلّغ عنه قبل كده متسجّل. راجع الدفع عند شركة الدفع قبل الإلغاء أو الشحن'
  ),
  held_pending_check: w(
    "Still not confirmed: the provider's latest answer says this payment is still pending, and the amount reported earlier is kept. Check the amount at the provider before shipping",
    'الدفعة لسه مش مؤكدة: آخر رد من شركة الدفع بيقول إنها لسه معلّقة، والمبلغ المبلّغ عنه قبل كده متسجّل. راجع المبلغ عند شركة الدفع قبل الشحن'
  ),
  held_refund_released: w(
    'No longer held: a status check at the provider says the held amount was given back to the customer, so this order is being cancelled. Check it at the provider',
    'الدفعة مابقتش معلّقة: فحص الحالة عند شركة الدفع بيقول إن المبلغ المعلّق رجع للعميل، فالطلب ده بيتلغي. راجعه عند شركة الدفع'
  ),
  late_capture_held: w(
    'A payment came in through an old link after the order moved to cash. The order was not marked paid again. Check whether it was already refunded before you refund the customer or cancel the cash collection',
    'وصلت دفعة من لينك قديم بعد ما الطلب اتحوّل للدفع عند الاستلام. الطلب ما اتعلّمش مدفوع تاني. شوف لو اترجّعت قبل كده قبل ما ترجّعها للعميل أو تلغي التحصيل'
  ),
  late_refund_full: w(
    'The late payment, taken after the order moved to cash, was refunded in full',
    'الدفعة المتأخرة اللي وصلت بعد التحويل للدفع عند الاستلام اترجّعت بالكامل'
  ),
  late_refund_partial: w(
    'Part of the late payment, taken after the order moved to cash, was refunded. The rest is not refunded yet',
    'جزء من الدفعة المتأخرة اللي وصلت بعد التحويل للدفع عند الاستلام اترجّع. والباقي لسه ما اترجّعش'
  ),
  late_refund_no_amount: w(
    'The provider reported a refund of the late payment without an amount. Check it at the provider',
    'شركة الدفع بلّغت عن استرداد للدفعة المتأخرة من غير مبلغ. راجعه عند شركة الدفع'
  ),
  paid_on_closed_order: w(
    'Not applied: the provider reports a payment on an order that is cancelled or closed. Check the order',
    'ما اتطبّقش: شركة الدفع بتقول إن فيه دفعة على طلب ملغي أو مقفول. راجع الطلب'
  ),
  captured_on_cancelled_order: w(
    'This payment is captured, but its order is cancelled. Refund the customer or reinstate the order',
    'الدفعة دي اتسحبت، بس الطلب بتاعها ملغي. رجّع الفلوس للعميل أو رجّع الطلب'
  ),
  ignored_downgrade: w(
    'Report received. Nothing changed: it would have moved a paid payment back to an earlier status',
    'وصل بلاغ. ومفيش تغيير: كانت هترجّع دفعة مدفوعة لحالة أقدم'
  ),
  ignored_late_held: w(
    'Report received. Nothing changed: a late payment is already recorded',
    'وصل بلاغ. ومفيش تغيير: الدفعة المتأخرة متسجّلة قبل كده'
  ),
  ignored_cash_switch: w(
    'Report received. Nothing changed: the online payment was closed when the order moved to cash',
    'وصل بلاغ. ومفيش تغيير: الدفعة الأونلاين اتقفلت لما الطلب اتحوّل للدفع عند الاستلام'
  ),
  ignored_late_refund: w(
    "Report received. Nothing changed: it is about the late payment's refund",
    'وصل بلاغ. ومفيش تغيير: بخصوص استرداد الدفعة المتأخرة'
  ),
  refund_notice_full: w(
    'The provider reports a refund and it was recorded: the payment is now fully refunded',
    'شركة الدفع بلّغت عن استرداد واتسجّل: الدفعة بقت مرجّعة بالكامل'
  ),
  refund_notice_partial: w(
    'The provider reports a refund and it was recorded: the payment is partly refunded',
    'شركة الدفع بلّغت عن استرداد واتسجّل: جزء من الدفعة اترجّع'
  ),
  refund_notice_recorded: w(
    "The provider reports a completed refund. The payment's status did not change",
    'شركة الدفع بلّغت عن استرداد مكتمل. وحالة الدفعة ما اتغيّرتش'
  ),
  refund_notice_matched: w(
    'The provider reports a refund that matches a refund request already made. It is not counted twice',
    'شركة الدفع بلّغت عن استرداد بيطابق طلب استرداد اتعمل قبل كده. وما اتحسبش مرتين'
  ),
  refund_notice_held_open_claim: w(
    'Not booked: the provider reports a completed refund under an id we do not know, while a refund sent from here is still open. Match it to that request, or book it by hand',
    'ما اتسجّلش: شركة الدفع بلّغت عن استرداد مكتمل برقم ما نعرفوش، وفيه استرداد اتبعت من هنا لسه مفتوح. اربطه بالطلب ده أو سجّله بإيدك'
  ),
  refund_notice_held_amount: w(
    "Not booked: the amount of the provider's refund notice was missing or could not be used, so the refunded total was not raised. Check the provider dashboard",
    'ما اتسجّلش: مبلغ إشعار الاسترداد من شركة الدفع ناقص أو مش مظبوط، فإجمالي المسترد ما زادش. راجع لوحة شركة الدفع'
  ),
  refund_notice_held_source: w(
    'Not booked: the provider reports a completed refund and we could not tell which refund it is. Check the provider dashboard',
    'ما اتسجّلش: شركة الدفع بلّغت عن استرداد مكتمل وما عرفناش ده أنهي استرداد. راجع لوحة شركة الدفع'
  ),
  refund_notice_failed: w(
    'Warning: the provider reports the refund failed',
    'تحذير: شركة الدفع بتقول إن الاسترداد فشل'
  ),
  refund_notice_pending: w(
    'The provider reports the refund is still pending',
    'شركة الدفع بتقول إن الاسترداد لسه معلّق'
  ),
  refund_checked: w('Refund status check with the provider', 'فحص حالة الاسترداد مع شركة الدفع'),
  checked_paid: w(
    "Status check: the provider's record says the payment went through",
    'فحص الحالة: سجل شركة الدفع بيقول إن الدفع تمّ'
  ),
  checked_failed: w(
    "Status check: the provider's record says this payment attempt did not go through",
    'فحص الحالة: سجل شركة الدفع بيقول إن محاولة الدفع دي ماتمّتش'
  ),
  confirmed_match: w("Checked with the provider's own record", 'اتراجع على سجل شركة الدفع نفسه'),
  corrected_status: w("Checked with the provider's own record", 'اتراجع على سجل شركة الدفع نفسه'),
  corrected_kind: w(
    "Checked with the provider's own record, which gives a different kind of event. Check it",
    'اتراجع على سجل شركة الدفع نفسه، وفيه نوع حدث مختلف. راجعها'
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
  cod_cash_on_voided_order: w(COD_VOIDED_CASH_ALERT, COD_VOIDED_CASH_ALERT_AR),
  cod_recorded: w('Cash on delivery recorded as collected', 'تحصيل الدفع عند الاستلام اتسجّل'),
  switched_to_cash: w(
    'The order moved to cash on delivery. The online payment was closed',
    'الطلب اتحوّل للدفع عند الاستلام. والدفعة الأونلاين اتقفلت'
  ),
  refund_requested_full: w(
    'Full refund requested. The provider has not confirmed it yet',
    'اتطلب استرداد كامل. وشركة الدفع لسه ما أكّدتش'
  ),
  refund_requested_partial: w(
    'Partial refund requested. The provider has not confirmed it yet',
    'اتطلب استرداد جزئي. وشركة الدفع لسه ما أكّدتش'
  ),
  refund_requested: w(
    'Refund requested. The provider has not confirmed it yet',
    'اتطلب استرداد. وشركة الدفع لسه ما أكّدتش'
  ),
  refund_accepted: w('The provider accepted the refund request', 'شركة الدفع قبلت طلب الاسترداد'),
  refund_recorded_full: w('A refund of this payment was recorded', 'اتسجّل استرداد للدفعة دي'),
  refund_recorded_partial: w('A refund of this payment was recorded', 'اتسجّل استرداد للدفعة دي'),
  instapay_refund_full: w(
    'The store recorded a refund it sent by InstaPay: the payment is now fully refunded',
    'المتجر سجّل استرداد بعته بإنستاباي: الدفعة بقت مرجّعة بالكامل'
  ),
  instapay_refund_partial: w(
    'The store recorded a refund it sent by InstaPay: the payment is partly refunded',
    'المتجر سجّل استرداد بعته بإنستاباي: جزء من الدفعة اترجّع'
  ),
  refund_store_recorded: w('The store recorded a refund', 'المتجر سجّل استرداد'),
  refund_request_settled: w(
    'An open refund request was settled another way',
    'طلب استرداد كان مفتوح اتسوّى بطريقة تانية'
  ),
  refund_match_confirmed: w(
    "A team member marked this refund request as the provider's refund it was linked to by amount, so it is no longer held back",
    'حد من الفريق علّم طلب الاسترداد ده إنه هو استرداد شركة الدفع اللي اتربط بيه بالمبلغ، فمابقاش متعلّق'
  ),
  refund_failed: w(
    'Warning: nothing was refunded by this request',
    'تحذير: الطلب ده ما رجّعش أي فلوس'
  ),
  refund_unknown: w(
    'Refund outcome unknown. Check with the provider',
    'نتيجة الاسترداد مش معروفة. راجع شركة الدفع'
  ),
  refund_review: w('Refund needs a human check', 'الاسترداد محتاج مراجعة'),
  refund_absorbed: w(
    "The provider's refund notice matched a refund request already made",
    'إشعار الاسترداد من شركة الدفع طابق طلب اتعمل قبل كده'
  ),
  refund_over: w(
    'Warning: the refund total is above the amount charged',
    'تحذير: إجمالي الاسترداد أكبر من المبلغ المحصّل'
  ),
  unknown: w('Not confirmed. Check the order status', 'الدفعة لسه مش مؤكدة. راجع حالة الطلب'),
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
  pending: w('The provider says the refund is pending', 'شركة الدفع بتقول إن الاسترداد معلّق'),
  completed: w('The provider says the refund is complete', 'شركة الدفع بتقول إن الاسترداد اكتمل'),
  failed: w(
    'Warning: the provider says the refund failed',
    'تحذير: شركة الدفع بتقول إن الاسترداد فشل'
  ),
};

/** Extra sentence for a reason code on a refused or reviewed refund. Known codes are NEVER printed as text a person typed. */
const REASON_NOTES: Record<string, Words> = {
  provider_rejected: w('The provider refused the request', 'شركة الدفع رفضت الطلب'),
  provider_unavailable: w('The provider could not be reached', 'ما قدرناش نوصل لشركة الدفع'),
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

const NEUTRAL_PROVIDER: Words = w('Payment provider', 'شركة الدفع');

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
/** Event types whose own name is their outcome (the ones with a size or a kind are decided in `classifyPaymentEvent`). */
const TYPE_ROWS: Record<string, string> = {
  webhook_confirmed: 'confirmed_match',
  refund_completed: 'refund_accepted',
  refund_failed: 'refund_failed',
  refund_indeterminate: 'refund_unknown',
  refund_reconciled: 'refund_request_settled',
  refund_webhook_absorbed: 'refund_absorbed',
  refund_reconcile_review: 'refund_review',
  cod_cash_on_voided_order: 'cod_cash_on_voided_order',
  refund_exceeds_charge: 'refund_over',
  refund_over_reconciled: 'refund_over',
  created: 'created',
};

const obj = (d: unknown): Record<string, unknown> =>
  d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A reason code the writers store on a status event, to its row. Unknown codes are `unknown`, never a guess. */
function reasonRow(e: PaymentEventInput, reason: string): string {
  const to = e.toStatus ?? '';
  switch (reason) {
    case 'held_stays_held':
      return 'held_stays_held';
    case 'failed_answer_on_held_payment':
      return 'held_failed_check';
    case 'pending_answer_on_held_payment':
      return 'held_pending_check';
    // the nightly auto-cancel sweep: a held payment the provider reports as given back, released so the order can be cancelled
    case 'held_payment_refunded_released':
      return 'held_refund_released';
    case 'amount_verified_by_status_poll':
      return 'amount_verified';
    case 'amount_verified_by_webhook':
      return 'amount_verified';
    case 'paid_amount_mismatch':
      return 'held_amount';
    case 'paid_amount_missing':
      return 'held_amount_missing';
    case 'paid_currency_mismatch':
      return 'held_currency';
    case 'late_capture_after_cash':
      return 'late_capture_held';
    case 'provider_paid_on_terminal_order':
      return 'paid_on_closed_order';
    // the hourly sweep: the payment row is already completed (money captured) and the order is cancelled
    case 'completed_payment_on_cancelled_order':
      return 'captured_on_cancelled_order';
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
      return to === 'refunded'
        ? 'instapay_refund_full'
        : to === 'partially_refunded'
          ? 'instapay_refund_partial'
          : 'unknown';
    case 'manual_refund_recorded':
      return 'refund_store_recorded';
    default:
      return COD_REASONS.has(reason) && to === 'completed' ? 'cod_recorded' : 'unknown';
  }
}

/** A refund notice (`flavour: refund`). The held and matched markers come BEFORE `to`: `to` alone never proves it was booked. */
function refundNoticeRow(e: PaymentEventInput, d: Record<string, unknown>): string {
  if (d.heldUnaccountedRefund) {
    const r = str(d.reason);
    return r === 'open_claim_id_unverified'
      ? 'refund_notice_held_open_claim'
      : r === 'refund_provenance_unknown'
        ? 'refund_notice_held_source'
        : 'refund_notice_held_amount';
  }
  if (d.absorbedClaimId) return 'refund_notice_matched';
  const s = str(d.refundStatus);
  if (s === 'failed') return 'refund_notice_failed';
  if (s === 'pending') return 'refund_notice_pending';
  if (s !== 'completed') return 'unknown';
  if (e.toStatus === 'refunded') return 'refund_notice_full';
  if (e.toStatus === 'partially_refunded') return 'refund_notice_partial';
  return e.toStatus ? 'unknown' : 'refund_notice_recorded';
}

/** A late payment's refund: full only when the recorded total reaches the capture, never from the headline alone. */
function lateRefundRow(d: Record<string, unknown>): string {
  const now = num(d.refundedMinor);
  const total = num(d.refundedTotalMinor);
  const captured = num(d.lateCaptureMinor);
  if (now === null || total === null || captured === null) return 'unknown';
  if (now === 0) return 'late_refund_no_amount';
  return captured > 0 && total >= captured ? 'late_refund_full' : 'late_refund_partial';
}

/** The gateway's own record against the delivery: a different KIND means nothing was applied, a different status means the record was. */
function correctedRow(d: Record<string, unknown>): string {
  const claimed = obj(d.claimed);
  const confirmed = obj(d.confirmed);
  if (!str(claimed.kind) || !str(confirmed.kind)) return 'unknown';
  return claimed.kind !== confirmed.kind ? 'corrected_kind' : 'corrected_status';
}

function webhookRow(e: PaymentEventInput, d: Record<string, unknown>): string {
  const from = e.fromStatus ?? '';
  const to = e.toStatus ?? '';
  const reason = str(d.reason);
  // markers first
  if (typeof d.ignored === 'string') return IGNORED_ROWS[d.ignored] ?? 'unknown';
  if (d.flavour === 'refund') return refundNoticeRow(e, d);
  if (reason && reason !== 'confirmed_by_status_only') {
    const r = reasonRow(e, reason);
    // a verifying message moves nothing when it is completed -> completed; moved from another status it is a payment received
    if (
      reason === 'amount_verified_by_status_poll' &&
      to === 'completed' &&
      from !== '' &&
      from !== 'completed'
    )
      return 'received_status_stated';
    if (
      reason === 'amount_verified_by_webhook' &&
      to === 'completed' &&
      from !== '' &&
      from !== 'completed'
    )
      return 'received';
    return r;
  }
  // then the status movement
  if (!to) return 'unknown';
  if (to !== from && from !== '') {
    if (to === 'completed')
      return reason === 'confirmed_by_status_only' ? 'received_status_only' : 'received';
    if (DEAD.has(to)) return 'attempt_failed';
    return 'status_moved';
  }
  // equality last
  return to === from ? 'message_no_change' : 'unknown';
}

/** Which row an event is, from what it stored. Rule order: markers and reasons, then the status movement, equality last. */
// pq-allow(unused-export): the tests classify events directly
export function classifyPaymentEvent(e: PaymentEventInput): string {
  const d = obj(e.details);
  const reason = str(d.reason);
  switch (e.eventType) {
    case 'webhook_corrected':
      return correctedRow(d);
    case 'refund_initiated':
      return d.isFullRefund === true
        ? 'refund_requested_full'
        : d.isFullRefund === false
          ? 'refund_requested_partial'
          : 'refund_requested';
    case 'late_capture_refunded':
      return lateRefundRow(d);
    case 'webhook':
    case 'webhook_received':
      return webhookRow(e, d);
    case 'refund': {
      // a known reason code first (the InstaPay and manual records); a typed one is a refund made through the provider
      const known = reason ? reasonRow(e, reason) : 'unknown';
      if (known !== 'unknown') return known;
      if (e.toStatus === 'refunded') return 'refund_recorded_full';
      if (e.toStatus === 'partially_refunded') return 'refund_recorded_partial';
      return 'unknown';
    }
    case 'status_change':
    case 'admin_action':
    case 'reconciliation': {
      if (reason) return reasonRow(e, reason);
      if (
        e.eventType === 'status_change' &&
        e.toStatus &&
        e.fromStatus &&
        e.toStatus !== e.fromStatus
      )
        return 'status_moved';
      return 'unknown';
    }
    // #1367: a refund matched by amount only, then marked by a person as the provider's refund (no longer held back)
    case 'refund_reconciled':
      return reason === 'match_confirmed' ? 'refund_match_confirmed' : 'refund_request_settled';
    default:
      return TYPE_ROWS[e.eventType] ?? 'unknown';
  }
}

/** The tone of a row. Only a row the event's own record proves is `success`; held, declined, pending and unmatched ones never are. */
// pq-allow(unused-export): the screen maps this to its icon and the tests check it
export function paymentEventTone(row: string): 'success' | 'warning' | 'neutral' {
  if (
    [
      'received',
      'received_status_only',
      'cod_recorded',
      'store_confirmed_transfer',
      'refund_notice_full',
      'refund_notice_partial',
      'instapay_refund_full',
      'instapay_refund_partial',
      'refund_store_recorded',
      'late_refund_full',
    ].includes(row)
  )
    return 'success';
  if (
    row.startsWith('held_') ||
    row.startsWith('refund_notice_held') ||
    [
      'attempt_failed',
      'checked_failed',
      'refund_failed',
      'refund_notice_failed',
      'refund_unknown',
      'refund_review',
      'refund_over',
      'late_capture_held',
      'late_refund_no_amount',
      'paid_on_closed_order',
      'cod_cash_on_voided_order',
      'captured_on_cancelled_order',
      'corrected_kind',
    ].includes(row)
  )
    return 'warning';
  return 'neutral';
}

/** The rows whose from / to pair IS the movement (the writer set the status in the same step): only these show a status chip. */
const CHIP_ROWS = new Set([
  'received',
  'received_status_only',
  'attempt_failed',
  'status_moved',
  'cod_recorded',
  'store_confirmed_transfer',
  'instapay_expired',
  'switched_to_cash',
  'refund_notice_full',
  'refund_notice_partial',
  'instapay_refund_full',
  'instapay_refund_partial',
  'refund_store_recorded',
]);

// The recorded amounts (integer minor units) by KIND. The sentence names the kind, never a bare number.
const AMOUNT_KINDS: Array<{ key: string; label: Words; currencyKey?: string }> = [
  {
    key: 'expectedFils',
    label: w('Expected amount', 'المبلغ المتوقع'),
    currencyKey: 'expectedCurrency',
  },
  {
    key: 'recordedPaidFils',
    label: w('Amount reported earlier', 'المبلغ المبلّغ عنه قبل كده'),
  },
  {
    key: 'paidAmountFils',
    label: w('Amount reported', 'المبلغ المبلّغ عنه'),
    currencyKey: 'paidCurrency',
  },
  {
    key: 'paidAmount',
    label: w('Amount reported', 'المبلغ المبلّغ عنه'),
    currencyKey: 'paidCurrency',
  },
  { key: 'receivedFils', label: w('Cash collected', 'الكاش اللي اتحصّل') },
  { key: 'reportedAmount', label: w('Amount reported', 'المبلغ المبلّغ عنه') },
  { key: 'eventMinor', label: w('Amount reported', 'المبلغ المبلّغ عنه') },
  {
    key: 'lateCaptureMinor',
    label: w('Late payment amount', 'مبلغ الدفعة المتأخرة'),
  },
  {
    key: 'settledMinor',
    label: w('Refunds reported', 'الاستردادات المبلّغ عنها'),
  },
  { key: 'chargedMinor', label: w('Amount charged', 'المبلغ المدفوع') },
  {
    key: 'refundedMinor',
    label: w('Refund amount in this notice', 'مبلغ الاسترداد في الإشعار ده'),
  },
  { key: 'refundedTotalMinor', label: w('Total refunded so far', 'إجمالي المسترد لحد دلوقتي') },
  { key: 'refundedAmount', label: w('Total refunded (our record)', 'إجمالي المسترد (سجلنا)') },
  { key: 'overMinor', label: w('Over by', 'الزيادة') },
  { key: 'planned', label: w('Planned', 'المخطط') },
  { key: 'credited', label: w('Credited', 'اللي اتضاف') },
  { key: 'wanted', label: w('Wanted', 'المطلوب') },
  { key: 'posted', label: w('Booked in the accounts', 'اللي اتسجّل في الحسابات') },
  { key: 'short', label: w('Short by', 'الناقص') },
];

/** `amount` / `amountMinor` mean different things on different events: the kind follows the row. */
function bareAmountLabel(row: string): Words {
  if (row === 'created' || row === 'store_confirmed_transfer')
    return w('Expected amount', 'المبلغ المتوقع');
  if (row.startsWith('instapay_refund')) return w('Amount sent', 'المبلغ اللي اتبعت');
  if (row === 'refund_store_recorded') return w('Amount recorded', 'المبلغ المسجّل');
  if (row === 'refund_request_settled') return w('Amount of the request', 'مبلغ الطلب');
  if (row === 'paid_on_closed_order') return w('Expected amount', 'المبلغ المتوقع');
  if (row === 'refund_notice_matched' || row === 'refund_absorbed')
    return w('Amount reported', 'المبلغ المبلّغ عنه');
  if (row.startsWith('refund_recorded')) return w('Refund amount', 'مبلغ الاسترداد');
  return w('Amount requested', 'المبلغ المطلوب');
}

/** Details no merchant should read, by key, each with its reason; every other key is shown under "Technical details". */
// pq-allow(unused-export): the short list the guard test checks (every entry needs a reason)
export const PAYMENT_DETAILS_HIDDEN: Record<string, string> = {
  reconciledBy: 'personal data: the id of the staff member who settled it by hand',
  matchedBy: 'personal data: the id of the staff member who matched the refund',
};

/** Rows where a reason somebody TYPED is shown as typed (a refund request, or a refund made through the provider). */
const PERSON_REASON_ROWS = new Set([
  'refund_requested_full',
  'refund_requested_partial',
  'refund_requested',
  'refund_recorded_full',
  'refund_recorded_partial',
]);
/** Held or refused rows: a reason code with no sentence of its own is still shown in the OPEN, as a code. */
const OPEN_CODE_ROWS = new Set(['refund_failed', 'refund_review', 'refund_over']);

// pq-allow(unused-export): the return type of explainPaymentEvent
export interface ExplainedPaymentEvent {
  row: string;
  tone: 'success' | 'warning' | 'neutral';
  headline: string;
  /** Sentences under the headline: the reason note, the amounts (each with its kind), a reason the staff typed. */
  notes: string[];
  /** `from -> to` ONLY when the row's movement is proven; otherwise null (no chip). */
  chip: { from: string; to: string } | null;
  /** Every other recorded key and value, for the "Technical details" block (open when the event is not understood). */
  technical: Array<[string, string]>;
  technicalOpen: boolean;
}

const shown = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : JSON.stringify(v);

/** The refund methods the store offers (`REFUND_METHODS`), as a merchant says them. */
const METHOD_WORDS: Record<string, Words> = {
  store_credit: w('Store credit', 'رصيد في المتجر'),
  cash: w('Cash', 'كاش'),
  bank_transfer: w('Bank transfer', 'تحويل بنكي'),
  manual: w('Manual', 'يدوي'),
  original: w('Original payment', 'وسيلة الدفع الأصلية'),
  original_payment: w('Original payment', 'وسيلة الدفع الأصلية'),
  gateway: w('Original payment', 'وسيلة الدفع الأصلية'),
};
const KIND_WORDS: Record<string, Words> = {
  payment: w('payment', 'دفعة'),
  refund: w('refund', 'استرداد'),
  authorize: w('authorisation', 'تفويض'),
};
const GATEWAY_STATUS_WORDS: Record<string, Words> = {
  completed: w('completed', 'اكتملت'),
  success: w('completed', 'اكتملت'),
  failed: w('failed', 'فشلت'),
  failure: w('failed', 'فشلت'),
  pending: w('pending', 'معلّقة'),
  processing: w('pending', 'معلّقة'),
};
const kindWord = (k: unknown, l: Locale) => (KIND_WORDS[str(k)] ?? w('transaction', 'عملية'))[l];
const gatewayWord = (s: unknown, l: Locale) =>
  (GATEWAY_STATUS_WORDS[str(s).toLowerCase()] ?? w('unclear', 'مش واضحة'))[l];

/** Everything the page says about one event, from what the event stored. */
export function explainPaymentEvent(e: PaymentEventInput, locale: Locale): ExplainedPaymentEvent {
  const row = classifyPaymentEvent(e);
  const d = obj(e.details);
  const notes: string[] = [];
  const technical: Array<[string, string]> = [];
  const used = new Set<string>();
  let headline = PAYMENT_EVENT_ROWS[row][locale];

  // the provider's own record: only what it gives is said; the notice's own words are added only when they differ
  if (row === 'corrected_kind' || row === 'corrected_status' || row === 'confirmed_match') {
    const c = obj(d.claimed);
    const g = obj(d.confirmed);
    used.add('claimed').add('confirmed').add('source');
    const sep = locale === 'ar' ? '، ' : ', ';
    const gives = `${kindWord(g.kind, locale)}${sep}${gatewayWord(g.status, locale)}`;
    const differs =
      row === 'corrected_kind'
        ? `${kindWord(c.kind, locale)}${sep}${gatewayWord(c.status, locale)}`
        : row === 'corrected_status' &&
            gatewayWord(c.status, locale) !== gatewayWord(g.status, locale)
          ? gatewayWord(c.status, locale)
          : null;
    headline =
      locale === 'ar'
        ? `اتراجع على سجل شركة الدفع نفسه، وهو بيقول: ${gives}${differs ? `. والإشعار قال: ${differs}` : ''}${row === 'corrected_kind' ? '. راجعها' : ''}`
        : `Checked with the provider's own record, which gives: ${gives}${differs ? `. The notice said: ${differs}` : ''}${row === 'corrected_kind' ? '. Check it' : ''}`;
  }

  // a reason: our own code gets its note (never shown as typed), a person's text is shown as typed on refund requests only
  if ('reason' in d) {
    used.add('reason');
    const r = d.reason;
    if (typeof r === 'string' && r.trim()) {
      if (REASON_NOTES[r]) notes.push(REASON_NOTES[r][locale]);
      else if (PERSON_REASON_ROWS.has(row) && !ROW_REASONS.has(r))
        notes.push(`${locale === 'ar' ? 'السبب' : 'Reason'}: ${r.trim()}`);
      else if (OPEN_CODE_ROWS.has(row) && !ROW_REASONS.has(r))
        notes.push(`${locale === 'ar' ? 'السبب (كود)' : 'Reason code'}: ${r}`);
      else if (!ROW_REASONS.has(r) && !row.startsWith('refund_notice_held'))
        technical.push(['reason', r]);
    } else if (r !== null && r !== undefined && r !== '') technical.push(['reason', shown(r)]);
  }
  // how the refund was given back, from the method the event stores (a known method in words, any other as stored)
  if (row === 'refund_store_recorded' || row === 'refund_request_settled') {
    const k = row === 'refund_store_recorded' ? 'method' : 'refundMethod';
    const m = d[k];
    if (typeof m === 'string' && m) {
      used.add(k);
      const word = METHOD_WORDS[m];
      if (word) notes.push(`${locale === 'ar' ? 'الطريقة' : 'Method'}: ${word[locale]}`);
      else technical.push([k, m]);
    }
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
  if (row.startsWith('refund_notice_held') && d.heldUnaccountedRefund) {
    used.add('heldUnaccountedRefund').add('reason');
  }
  if (row.startsWith('refund_notice') && 'absorbedClaimId' in d && !d.absorbedClaimId)
    used.add('absorbedClaimId');

  const amounts: string[] = [];
  const addAmount = (label: Words, v: unknown, cur: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return;
    const code = typeof cur === 'string' && cur.trim() ? cur.trim().toUpperCase() : null;
    // the admin's own money format per language (`30.00 ج.م` / `EGP 30.00`), in the stored currency when there is one
    amounts.push(
      `${label[locale]}: ${formatMoney(v, locale, { currency: code ?? undefined, fixedDecimals: true })}`
    );
  };
  // `paidAmount` on a status check that stated no amount is OUR due amount, never the message's
  const statusOnly = d.reason === 'confirmed_by_status_only' || d.amountUnverified === true;
  for (const a of AMOUNT_KINDS) {
    if (typeof d[a.key] !== 'number') continue;
    // a late refund notice with no amount stores 0: it is not an amount anybody stated
    if (row === 'late_refund_no_amount' && a.key === 'refundedMinor') {
      used.add(a.key);
      continue;
    }
    // the refund-over check stores the TOTAL refunded (no notice arrived)
    const label =
      statusOnly && (a.key === 'paidAmount' || a.key === 'paidAmountFils')
        ? w('Amount due', 'المبلغ المطلوب')
        : row === 'refund_over' && a.key === 'refundedMinor'
          ? w('Total refunded', 'إجمالي المسترد')
          : a.label;
    addAmount(label, d[a.key], a.currencyKey ? d[a.currencyKey] : undefined);
    used.add(a.key);
    if (a.currencyKey && typeof d[a.currencyKey] === 'string') used.add(a.currencyKey);
  }
  for (const k of ['amount', 'amountMinor']) {
    if (typeof d[k] !== 'number') continue;
    addAmount(bareAmountLabel(row), d[k], d.currency);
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
  const chip =
    CHIP_ROWS.has(row) && e.fromStatus && e.toStatus && e.fromStatus !== e.toStatus
      ? { from: e.fromStatus, to: e.toStatus }
      : null;
  return {
    row,
    tone: paymentEventTone(row),
    headline,
    notes,
    chip,
    technical,
    technicalOpen: row === 'unknown',
  };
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
  'reconciled_by_merchant',
  'confirmed_by_status_only',
  'amount_verified_by_webhook',
  'amount_verified_by_status_poll',
  'held_stays_held',
  'failed_answer_on_held_payment',
  ...COD_REASONS,
]);

/**
 * How each row earned its sentence. A specific sentence (who did it, where, that something matches, outside the platform, full or
 * partial) is allowed only on a row a test reached through its REAL entry point (the webhook service, a status check, the DO
 * operation of the route, a return completion): `driven` names a scenario of `apps/api/workers-do/payment-event-words-1217.test.ts`.
 * Every other row is `careful`: neutral or warning, and it repeats only what the event stores (a unit test bans the claim words).
 */
// pq-allow(unused-export): the proof table the workerd test and the unit test check row by row
export const PAYMENT_EVENT_ROW_PROOF: Record<
  string,
  { mode: 'driven'; test: string } | { mode: 'careful'; why: string }
> = {
  created: { mode: 'driven', test: 'webhook completed at the full amount' },
  status_moved: { mode: 'driven', test: 'processing, then processing again' },
  received: { mode: 'driven', test: 'webhook completed at the full amount' },
  received_status_only: { mode: 'driven', test: 'status poll without an amount' },
  received_status_stated: {
    mode: 'careful',
    why: 'its writer (amountSource status_poll_stated) exists only in #1539 follow-up',
  },
  amount_verified: { mode: 'driven', test: 'status poll without an amount' },
  attempt_failed: { mode: 'driven', test: 'a DECLINED payment' },
  message_no_change: { mode: 'driven', test: 'processing, then processing again' },
  held_amount: { mode: 'driven', test: 'webhook completed SHORT' },
  held_amount_missing: {
    mode: 'careful',
    why: 'no real adapter delivers a payment without an amount',
  },
  held_currency: { mode: 'careful', why: 'the v2 adapters only deliver EGP' },
  held_stays_held: { mode: 'driven', test: 'a status check with no amount after a short report' },
  held_failed_check: { mode: 'careful', why: 'writer exists only in #1539' },
  held_pending_check: {
    mode: 'careful',
    why: 'written by the held-payment webhook and status paths of #1548; no scenario drives a pending answer yet',
  },
  held_refund_released: {
    mode: 'careful',
    why: 'written by the nightly auto-cancel sweep after a live provider call (#1548)',
  },
  late_capture_held: { mode: 'driven', test: 'a late payment after the order moved to cash' },
  late_refund_full: { mode: 'driven', test: 'a late payment after the order moved to cash' },
  late_refund_partial: { mode: 'driven', test: 'a late payment after the order moved to cash' },
  late_refund_no_amount: { mode: 'driven', test: 'a late payment after the order moved to cash' },
  paid_on_closed_order: {
    mode: 'careful',
    why: 'written by the auto-cancel job after a live provider call',
  },
  captured_on_cancelled_order: {
    mode: 'careful',
    why: 'written by the hourly reconcile sweep for a completed payment on a cancelled order; no scenario drives it',
  },
  ignored_downgrade: { mode: 'driven', test: 'a failed notice after the payment was captured' },
  ignored_late_held: { mode: 'driven', test: 'a late payment after the order moved to cash' },
  ignored_cash_switch: { mode: 'driven', test: 'a closed-by-cash-switch notice' },
  ignored_late_refund: { mode: 'driven', test: 'a closed-by-cash-switch notice' },
  refund_notice_full: { mode: 'driven', test: 'provider refund notice that brings' },
  refund_notice_partial: { mode: 'driven', test: 'provider refund notice, partial' },
  refund_notice_recorded: {
    mode: 'careful',
    why: 'a completed notice after a full manual refund now books the late second payout (row 3692), so no scenario leaves it unmoved',
  },
  refund_notice_matched: { mode: 'driven', test: 'refund notice that matches a refund we sent' },
  refund_notice_held_open_claim: {
    mode: 'driven',
    test: 'Kashier: notice under an id we do not know',
  },
  refund_notice_held_amount: { mode: 'driven', test: 'refund notice whose amount is more' },
  refund_notice_held_source: {
    mode: 'careful',
    why: 'no scenario drives a notice of unknown provenance',
  },
  refund_notice_failed: { mode: 'driven', test: 'refund notices that are failed, then pending' },
  refund_notice_pending: { mode: 'driven', test: 'refund notices that are failed, then pending' },
  refund_checked: { mode: 'careful', why: 'written by the order route after a live provider call' },
  checked_paid: {
    mode: 'careful',
    why: 'written by the status check service after a live provider call',
  },
  checked_failed: {
    mode: 'careful',
    why: 'written by the status check service after a live provider call',
  },
  confirmed_match: { mode: 'driven', test: 'Kashier A' },
  corrected_status: { mode: 'driven', test: 'Kashier B' },
  corrected_kind: {
    mode: 'careful',
    why: 'the webhook service applies the gateway payload, so the kinds always agree',
  },
  store_confirmed_transfer: { mode: 'driven', test: 'the store confirms an InstaPay transfer' },
  instapay_expired: { mode: 'driven', test: 'an InstaPay hold expires' },
  receipt_submitted: { mode: 'driven', test: 'an InstaPay receipt is submitted' },
  receipt_rejected: { mode: 'driven', test: 'an InstaPay receipt is submitted' },
  cod_recorded: { mode: 'driven', test: 'cash collected on delivery' },
  cod_cash_on_voided_order: {
    mode: 'driven',
    test: 'cash collected on delivery of a voided COD order',
  },
  switched_to_cash: { mode: 'driven', test: 'a late payment after the order moved to cash' },
  refund_requested_full: { mode: 'driven', test: 'refund requested in full' },
  refund_requested_partial: { mode: 'driven', test: 'partial refund requested, refused' },
  refund_requested: {
    mode: 'careful',
    why: 'an old shape: the writer always stores the full / partial marker',
  },
  refund_accepted: { mode: 'driven', test: 'refund requested in full' },
  refund_recorded_full: {
    mode: 'careful',
    why: 'written by the refund route; the route is not run here',
  },
  refund_recorded_partial: {
    mode: 'careful',
    why: 'written by the refund route; the route is not run here',
  },
  instapay_refund_full: { mode: 'driven', test: 'the merchant records an InstaPay refund' },
  instapay_refund_partial: { mode: 'driven', test: 'the merchant records an InstaPay refund' },
  refund_store_recorded: { mode: 'driven', test: 'the merchant records a refund as store credit' },
  refund_request_settled: { mode: 'driven', test: 'a card refund times out' },
  refund_match_confirmed: {
    mode: 'careful',
    why: 'written by the operator route of #1367 that confirms an amount-only refund match; no scenario drives it',
  },
  refund_failed: { mode: 'driven', test: 'partial refund requested, refused' },
  refund_unknown: { mode: 'driven', test: 'partial refund requested, refused' },
  refund_review: { mode: 'careful', why: 'no scenario drives the review events' },
  refund_absorbed: { mode: 'driven', test: 'refund notice that matches a refund we sent' },
  refund_over: { mode: 'driven', test: 'already refunded by hand' },
  unknown: { mode: 'careful', why: 'by design nothing writes it' },
};
