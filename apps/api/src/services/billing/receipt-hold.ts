/**
 * Ruling RECEIPT-KEEPS-SHOP-OPEN-1: an InstaPay receipt for a plan that waits for OUR review keeps the store open. One
 * decision, read by every place that pauses a store, warns the merchant about a pause, or tells them what happens next.
 *
 *  - A receipt holds when its plan claim is `pending`, the receipt is `submitted`, its transfer is not older than the last
 *    payment (DATE_TOO_OLD), and its reference never paid for anything in any store. A clearer photo of a transfer we rejected
 *    for this store is a new receipt like any other: the limit below bounds it.
 *  - A hold has no time limit: the merchant is never punished because our review is slow.
 *  - A receipt rejected AFTER the due date gives RECEIPT_RETRY_DAYS to send the right one. Only the first
 *    MAX_REJECTED_RECEIPTS per due date do; after that a new receipt neither holds nor gives time.
 *  - Ruling RECEIPT-THEN-CANCEL-1: a cancellation waits for our answer while a receipt holds. Approved = the paid period runs, then
 *    the plan ends; rejected = the plan ends at once, or at its due date if that is later. The 3 days above are not given.
 *
 * Nothing is stored: the answer is derived from the claims, so running the daily job twice gives the same answer.
 */
import { withStore } from '@ebda/database';
import { normalizeInstapayReference } from '@ebda/shared';
import { utcDay } from '../../lib/jobs/daily-keyed-count';
import logger from '../../lib/logger';
import { sendAlert } from '../alerts.service';
import { redis } from '../redis.service';
import { d1All, onD1 } from '../platform/billing-d1';
import { INSTAPAY_GRACE_DAYS, REMINDER_OFFSETS, addDays } from './period';

const MAX_REJECTED_RECEIPTS = 2;
const RECEIPT_RETRY_DAYS = INSTAPAY_GRACE_DAYS;
const DAY = 86_400_000;
const REMINDER_RECORD_TTL_S = 2 * 24 * 3600;

/** The idempotency key of a manual payment: one per (method, payer reference). */
export const manualPaymentKey = (method: 'instapay' | 'bank' | 'cash', reference: string) =>
  `manual:${method}:${(method === 'instapay' ? (normalizeInstapayReference(reference) ?? reference) : reference).trim().toLowerCase()}`;

interface ReceiptReview {
  /** A plan receipt of this store waits for our answer. */
  waiting: boolean;
  /** ...and it can keep a store open until we answer; whether it keeps THIS one open also needs `receiptHolds`. */
  keepsOpen: boolean;
  /** The waiting receipt the merchant is told about (the one that keeps the store open, if any); `dueMinor` = what we asked for. */
  receipt: { amountMinor: number; dueMinor: number; sentAt: Date } | null;
  /** Our last answer for this due date was a rejection; `last` = a further receipt no longer delays the pause. */
  rejected: { note: string | null; last: boolean } | null;
  /** When the store pauses, given the date it would pause without the rejected receipts. */
  pauseAt(base: Date): Date;
}

/** Did this transfer reference already pay for something, in any store? */
async function referenceSpent(reference: string): Promise<boolean> {
  // Off D1 the unique transfer reference alone refuses a used one at submit.
  if (!(await onD1())) return false;
  const used = await d1All(
    `SELECT id FROM billing_events WHERE idempotency_key = ? AND status = 'succeeded'`,
    manualPaymentKey('instapay', reference)
  );
  return used.length > 0;
}

export async function receiptReview(storeId: string, dueAt: Date | null): Promise<ReceiptReview> {
  const plan = { method: 'instapay', NOT: { planCode: { startsWith: 'addon:' } } };
  const { waiting, rejectedAt, lastAnswer } = await withStore(storeId, async tx => {
    const pending = await tx.manualPaymentClaim.findMany({
      where: { ...plan, storeId, status: 'pending' },
      orderBy: { createdAt: 'desc' }, // the merchant is told about the newest one
      select: { id: true, payerReference: true, amountMinor: true, createdAt: true },
    });
    const receipts = pending.length
      ? await tx.instapayReceipt.findMany({
          where: { storeId, claimId: { in: pending.map(c => c.id) }, status: 'submitted' },
          select: { claimId: true, flags: true, amountMinor: true },
        })
      : [];
    const rejected = dueAt
      ? await tx.manualPaymentClaim.findMany({
          where: { ...plan, storeId, status: 'rejected', reviewedAt: { gt: dueAt } },
          orderBy: { reviewedAt: 'asc' },
          take: MAX_REJECTED_RECEIPTS,
          select: { reviewedAt: true },
        })
      : [];
    // What the merchant reads: our newest answer, from the first reminder for this due date on.
    const answered = dueAt
      ? await tx.manualPaymentClaim.findMany({
          where: {
            ...plan,
            storeId,
            status: { in: ['rejected', 'confirmed'] },
            reviewedAt: { gt: addDays(dueAt, -REMINDER_OFFSETS[0]) },
          },
          orderBy: { reviewedAt: 'desc' },
          take: 1,
          select: { status: true, reviewNote: true },
        })
      : [];
    return {
      waiting: pending.flatMap(c => {
        const receipt = receipts.find(r => r.claimId === c.id);
        return receipt
          ? [
              {
                reference: c.payerReference,
                tooOld: receipt.flags.includes('DATE_TOO_OLD'),
                shown: {
                  amountMinor: receipt.amountMinor ?? c.amountMinor,
                  dueMinor: c.amountMinor,
                  sentAt: c.createdAt,
                },
              },
            ]
          : [];
      }),
      rejectedAt: rejected.flatMap(c => (c.reviewedAt ? [c.reviewedAt] : [])),
      lastAnswer: answered[0],
    };
  });
  const noMoreTime = rejectedAt.length >= MAX_REJECTED_RECEIPTS;
  let holding: (typeof waiting)[number] | undefined;
  if (!noMoreTime) {
    for (const r of waiting) {
      if (r.tooOld || (await referenceSpent(r.reference))) continue;
      holding = r;
      break;
    }
  }
  const last = rejectedAt.at(-1);
  return {
    waiting: waiting.length > 0,
    keepsOpen: !!holding,
    receipt: (holding ?? waiting[0])?.shown ?? null,
    rejected:
      lastAnswer?.status === 'rejected'
        ? { note: lastAnswer.reviewNote ?? null, last: noMoreTime }
        : null,
    pauseAt: base => {
      const retryUntil = last ? addDays(last, RECEIPT_RETRY_DAYS) : base;
      return retryUntil.getTime() > base.getTime() ? retryUntil : base;
    },
  };
}

/** A receipt keeps only a LIVE InstaPay subscription's store open: a canceled one is closed already, a card one is charged. */
export function receiptHolds(
  sub: { billingMethod: string | null; status: string } | null | undefined,
  review: Pick<ReceiptReview, 'keepsOpen'>
): boolean {
  return (
    review.keepsOpen &&
    sub?.billingMethod === 'instapay' &&
    ['trialing', 'active', 'past_due'].includes(sub.status)
  );
}

/**
 * RECEIPT-THEN-CANCEL-1: does approving a receipt sent at `sentAt` leave the merchant's cancellation in place? Yes when they
 * pressed cancel after sending it. A receipt sent after the cancellation means they go on; no kept time = as before, it goes on.
 * An ended plan carries a time only when the merchant's own cancellation ended it (`downgradeToFree`).
 */
export function cancellationStays(
  sub:
    | { status: string; cancelAtPeriodEnd: boolean; cancelRequestedAt: Date | null }
    | null
    | undefined,
  sentAt: Date | null | undefined
): boolean {
  return (
    !!sub &&
    (sub.cancelAtPeriodEnd || sub.status === 'canceled') &&
    !!sub.cancelRequestedAt &&
    !!sentAt &&
    sentAt.getTime() <= sub.cancelRequestedAt.getTime()
  );
}

/**
 * Until when an unpaid InstaPay store stays open; null = no date (paused, a waiting receipt keeps it open, or the merchant
 * cancelled: then the plan's own end counts). Before the billing job has marked the row overdue this is the date that job will write.
 */
export function openUntilOf(
  sub: {
    billingMethod: string | null;
    status: string;
    nextRetryAt: Date | null;
    cancelAtPeriodEnd: boolean;
  },
  dueAt: Date | null,
  review: ReceiptReview
): Date | null {
  if (sub.billingMethod !== 'instapay' || !dueAt || review.keepsOpen || sub.cancelAtPeriodEnd)
    return null;
  if (sub.status === 'past_due') return sub.nextRetryAt && review.pauseAt(sub.nextRetryAt);
  return review.rejected && ['active', 'trialing'].includes(sub.status)
    ? review.pauseAt(addDays(dueAt, INSTAPAY_GRACE_DAYS))
    : null;
}

/** Move the pause date of an overdue InstaPay row forward; a row that changed meanwhile is left alone. */
export async function movePauseDate(
  sub: { id: string; storeId: string; nextRetryAt: Date | null },
  to: Date
): Promise<void> {
  if (!sub.nextRetryAt || to.getTime() <= sub.nextRetryAt.getTime()) return;
  await withStore(sub.storeId, tx =>
    tx.storeSubscription.updateMany({
      where: {
        id: sub.id,
        storeId: sub.storeId,
        status: 'past_due',
        billingMethod: 'instapay',
        nextRetryAt: sub.nextRetryAt,
      },
      data: { nextRetryAt: to },
    })
  );
}

/**
 * After a plan receipt was rejected: give the time it earns and return the date the store stays open until, for the
 * merchant's message, and whether it was the last one that gives time. Null = no date to promise (not due yet, already paused,
 * no time left, or another receipt holds). The daily job derives the same date, so a failure here loses only the date in the message.
 */
export async function pauseDateAfterRejection(
  storeId: string,
  now: Date = new Date()
): Promise<{ openUntil: Date; last: boolean } | null> {
  try {
    const sub = await withStore(storeId, tx =>
      tx.storeSubscription.findUnique({ where: { storeId } })
    );
    if (!sub || sub.billingMethod !== 'instapay' || sub.cancelAtPeriodEnd) return null;
    if (!['active', 'trialing', 'past_due'].includes(sub.status)) return null;
    const dueAt =
      sub.status === 'trialing' ? (sub.trialEndsAt ?? sub.currentPeriodEnd) : sub.currentPeriodEnd;
    if (!dueAt || dueAt.getTime() > now.getTime()) return null;
    if (sub.status === 'past_due' && !sub.nextRetryAt) return null;
    const review = await receiptReview(storeId, dueAt);
    const pauseAt = review.pauseAt(sub.nextRetryAt ?? addDays(dueAt, INSTAPAY_GRACE_DAYS));
    if (sub.status === 'past_due') await movePauseDate(sub, pauseAt);
    return !review.keepsOpen && pauseAt.getTime() > now.getTime()
      ? { openUntil: pauseAt, last: !!review.rejected?.last }
      : null;
  } catch (err) {
    logger.error({ err, storeId }, '[billing] pause date after a rejected receipt failed');
    return null;
  }
}

/** One reminder per UTC day, also when the daily job runs twice. Without a working record we remind: twice beats never. */
async function claimReminderDay(lock: string): Promise<boolean> {
  try {
    return await redis.acquireLock(lock, REMINDER_RECORD_TTL_S);
  } catch (err) {
    logger.warn({ err }, '[billing] waiting-receipts reminder: no record of today, sending');
    return true;
  }
}

/**
 * The daily reminder to OUR team: plan receipts that wait for a review (each may be keeping a store open). Store ids and
 * waiting days only, never who paid or the reference. Returns how many stores wait; never throws into the billing job.
 */
export async function remindTeamOfWaitingReceipts(now: Date = new Date()): Promise<number> {
  try {
    if (!(await onD1('payments'))) return 0;
    const rows = await d1All<{ store_id: string; since: number }>(
      `SELECT c.store_id, MIN(c.created_at) AS since FROM manual_payment_claims c
         JOIN instapay_receipts r ON r.claim_id = c.id AND r.status = 'submitted'
        WHERE c.status = 'pending' AND c.plan_code NOT LIKE 'addon:%'
        GROUP BY c.store_id ORDER BY since`
    );
    const oldest = rows[0];
    if (!oldest) return 0;
    const days = (since: number) => Math.max(0, Math.floor((now.getTime() - since) / DAY));
    const lock = `billing-receipts-waiting:${utcDay(now.getTime()).day}`;
    if (!(await claimReminderDay(lock))) return rows.length;
    const outcome = await sendAlert({
      level: 'p1',
      source: 'billing.receipts_waiting',
      title:
        days(oldest.since) >= 2
          ? 'Plan receipts have waited 2 days or more for our review'
          : 'Plan receipts wait for our review',
      body: [
        `${rows.length} store(s). A waiting receipt keeps the store open until we answer it.`,
        ...rows.slice(0, 30).map(r => `${r.store_id}: ${days(r.since)} day(s)`),
      ].join('\n'),
    });
    // Nobody was told: a second run today may try again.
    if (outcome === 'failed' || outcome === 'skipped') await redis.releaseLock(lock);
    return rows.length;
  } catch (err) {
    logger.error({ err }, '[billing] waiting-receipts reminder failed');
    return 0;
  }
}
