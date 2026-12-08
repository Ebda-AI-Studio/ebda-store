/**
 * What happens when a store's trial ends, in ONE place: the setup's plan step, the trial email and the billing page
 * all print this text. The billing job decides (apps/api/src/services/billing: period.ts, renewSubscription,
 * manualPayDue); `tests/unit/trial-end-text.test.ts` fails when the two day counts here differ from that code.
 *
 *  - instapay: payment is due when the trial ends; not confirmed PAUSE_DAYS later = the store is paused. A receipt that
 *    waits for our review keeps the store open until we answer; after two rejected receipts for one due date a new one no
 *    longer does (docs/rulings/RECEIPT-KEEPS-SHOP-OPEN-1.md).
 *  - card: charged when the trial ends; after the last failed retry the store takes no new orders.
 *  - none: no payment method; the store takes no new orders from the end of the trial.
 * There is no free plan to fall back on: a lapsed store takes no orders, so no case may promise one.
 */
export const TRIAL_LENGTH_DAYS = 14;
// pq-allow(unused-export): test seam, tests/unit/trial-end-text.test.ts compares it with INSTAPAY_GRACE_DAYS
export const UNPAID_PAUSE_DAYS = 3;

/** `cancelled`: the plan was cancelled during the trial, so it ends with the trial: nothing is due and there are no extra days. */
export type TrialEndMethod = 'instapay' | 'card' | 'none' | 'cancelled';

const DAY_MS = 86_400_000;

/** A date as the merchant reads it, in Cairo time and with Latin digits. */
function cairoDate(at: Date, lang: 'ar' | 'en'): string {
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Cairo',
  }).format(at);
}

/** Calendar days in Cairo from `now` to `end`: 0 = today, 1 = tomorrow. Hours would call an end later today "tomorrow". */
export function cairoDaysUntil(end: Date, now: Date): number {
  const day = (at: Date) =>
    Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(at));
  return Math.max(0, Math.round((day(end) - day(now)) / DAY_MS));
}

/** The exception to "not confirmed = paused": printed right after it, wherever it is said. */
const RECEIPT_WAITS = {
  ar: 'لو بعت إيصال إنستاباي ولسه بنراجعه، متجرك بيفضل مفتوح لحد ما نرد عليك. لو رفضنا إيصالين لنفس ميعاد الدفع، الإيصال اللي بعدهم مش هيأجل وقف المتجر.',
  en: 'If you sent an InstaPay receipt and we are still checking it, your store stays open until we answer. After two rejected receipts for the same due date, another receipt does not delay the pause.',
};

/** A confirmation needs the receipt: so upload it early. */
const RECEIPT_EARLY = {
  ar: 'ارفع إيصال انستاباي بدري من صفحة الاشتراك، عشان الدفع يتأكد في ميعاده.',
  en: 'Upload your InstaPay receipt early on the billing page, so the payment is confirmed in time.',
};

/** When an InstaPay store whose payment was due at `dueAt` is paused. */
function unpaidPauseAt(dueAt: Date): Date {
  return new Date(dueAt.getTime() + UNPAID_PAUSE_DAYS * DAY_MS);
}

/**
 * Is "your store stays open while we check your receipt" true for this shop? Only when no receipt waits (the sentence is a
 * condition) or the waiting one keeps the store open (the rule of `receiptReview` in apps/api billing/receipt-hold.ts).
 * A receipt that waits but cannot keep it open (a used reference, a transfer too old) must not hear it.
 */
export function receiptSentenceTrue(review?: { waiting: boolean; keepsOpen: boolean }): boolean {
  return !review || !review.waiting || review.keepsOpen;
}

export function trialEndText(
  input: {
    method: TrialEndMethod;
    trialEndsAt: Date | string;
    /** What the receipt review says for this shop; left out = the sentence stays (a page with no review at hand). */
    receipt?: { waiting: boolean; keepsOpen: boolean };
  },
  lang: 'ar' | 'en'
): string {
  const end = new Date(input.trialEndsAt);
  const date = cairoDate(end, lang);
  if (input.method === 'cancelled') {
    return lang === 'ar'
      ? `إنت لغيت الاشتراك، فهيخلص مع التجربة يوم ${date}. من ساعتها المتجر مش هيستقبل طلبات جديدة، ومش مطلوب منك أي دفع. منتجاتك وطلباتك هتفضل محفوظة.`
      : `You cancelled your plan, so it ends with the trial on ${date}. From then on your store takes no new orders, and nothing is due. Your products and orders are kept.`;
  }
  if (input.method === 'instapay') {
    const pause = cairoDate(unpaidPauseAt(end), lang);
    const keep = receiptSentenceTrue(input.receipt);
    const waits = {
      ar: keep ? `${RECEIPT_WAITS.ar} ` : '',
      en: keep ? `${RECEIPT_WAITS.en} ` : '',
    };
    return lang === 'ar'
      ? `التجربة بتخلص يوم ${date}، وده ميعاد دفع اشتراكك. لو الدفع ما اتأكدش لحد يوم ${pause}، المتجر هيقف مؤقتًا، ومنتجاتك وطلباتك هتفضل محفوظة. ${waits.ar}${RECEIPT_EARLY.ar}`
      : `Your trial ends on ${date}, and your payment is due that day. If it is not confirmed by ${pause}, your store is paused. Your products and orders are kept. ${waits.en}${RECEIPT_EARLY.en}`;
  }
  if (input.method === 'card') {
    return lang === 'ar'
      ? `التجربة بتخلص يوم ${date}، وساعتها هنخصم اشتراكك من الكارت. لو الخصم ما نفعش بعد كذا محاولة، المتجر مش هيستقبل طلبات جديدة، ومنتجاتك وطلباتك هتفضل محفوظة.`
      : `Your trial ends on ${date}, and we charge your card then. If the charge keeps failing, your store stops taking new orders. Your products and orders are kept.`;
  }
  return lang === 'ar'
    ? `التجربة بتخلص يوم ${date}، ولازم تختار طريقة دفع لاشتراكك قبلها. لو ما اخترتش، المتجر هيقف عن استقبال الطلبات الجديدة، ومنتجاتك وطلباتك هتفضل محفوظة.`
    : `Your trial ends on ${date}. Choose how to pay for your plan before then. If you do not, your store pauses: it takes no new orders. Your products and orders are kept.`;
}

/** The same rule for a renewal (no trial): an InstaPay payment due at `dueAt`. */
export function unpaidRenewalText(dueAt: Date | string, lang: 'ar' | 'en'): string {
  const pause = cairoDate(unpaidPauseAt(new Date(dueAt)), lang);
  return lang === 'ar'
    ? `لو الدفع ما اتأكدش لحد يوم ${pause}، المتجر هيقف مؤقتًا، ومنتجاتك وطلباتك هتفضل محفوظة. ${RECEIPT_WAITS.ar} ${RECEIPT_EARLY.ar}`
    : `If your payment is not confirmed by ${pause}, your store is paused. Your products and orders are kept. ${RECEIPT_WAITS.en} ${RECEIPT_EARLY.en}`;
}
