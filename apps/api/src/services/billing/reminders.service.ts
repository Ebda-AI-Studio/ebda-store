/**
 * Payment reminders (Ruling EBDA-FUNNEL-12): 7, 3 and 1 days before a trial or
 * period ends, and on the due day — email + the bell; the in-admin banner is
 * derived from the billing state (`dueSoon`), and WhatsApp is a wa.me link only.
 *
 * Idempotent: a reminder is sent only by WINNING the insert of its
 * `billing_reminders` row (UNIQUE subscription + due date + kind), so a second
 * run the same day sends nothing. Only the most specific due offset is sent: a
 * job that missed days does not replay the older reminders.
 */
import { prisma, withStore, type Prisma } from '@ebda/database';
import {
  BILLING_GRACE_REMINDER_KINDS,
  BILLING_PAYMENT_REMINDER_KINDS,
  BILLING_REMINDER_KINDS,
  TRIAL_RECAP_DAYS_BEFORE_END,
  cairoDaysUntil,
  trialEndText,
} from '@ebda/shared';
import { acrossBilling, d1All, d1Run, onD1 } from '../platform/billing-d1';
import { config } from '../../config';
import { getEntityStoreId } from '../../lib/definer';
import logger from '../../lib/logger';
import { isUnknownOutcomeError } from '../../lib/unknown-outcome';
import { isStoreGoneError } from '../../lib/jobs/store-gone';
import { EmailService } from '../email.service';
import { sendUnlessSuppressed } from '../mail-transport';
import { processLifecycleEmail, trialEndOf } from '../lifecycle-emails.service';
import { socketService } from '../socket.service';
import {
  FREE_PLAN_CODE,
  GRANTED_PLAN_CODES,
  INSTAPAY_GRACE_DAYS,
  REMINDER_OFFSETS,
  addDays,
  isInterval,
  priceFor,
} from './period';
import { instapayHandle, supportContact } from './manual-config';
import { chargeFor, ledgerVat } from './charge-amount';
import { isBillableStoreId } from './account.service';
import { receiptReview } from './receipt-hold';
import { deliverBillingEffect, type BillingEffect } from './billing-notify';

const DAY = 86_400_000;
export type ReminderKind = (typeof BILLING_PAYMENT_REMINDER_KINDS)[number];

/**
 * A reminder kind outside the shared list is never written. There is no database CHECK on `billing_reminders.kind` any more
 * (migration 0013, Ruling BILLING-REMINDERS-REBUILD-1), so this is the one place that holds the line: both writers call it before
 * they insert, and tests/unit/billing-reminder-kinds.test.ts fails if it is skipped or if the writers use a kind it refuses.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/billing-reminder-kinds.test.ts
export function assertBillingReminderKind(kind: string): void {
  if (!(BILLING_REMINDER_KINDS as readonly string[]).includes(kind))
    throw new Error(
      `billing reminder kind "${kind}" is not one of ${BILLING_REMINDER_KINDS.join(', ')}`
    );
}

/** The due date a reminder counts down to (trial end, period end), or null. */
export function reminderDueAt(sub: {
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}): Date | null {
  if (sub.status === 'trialing') return sub.trialEndsAt ?? sub.currentPeriodEnd;
  if (sub.status === 'active' || sub.status === 'past_due') return sub.currentPeriodEnd;
  return null;
}

/**
 * Which reminder is due at `now` for a due date, or null: the SMALLEST offset N
 * with now >= due - N days, and only until the end of the due day.
 */
export function reminderKindAt(dueAt: Date, now: Date): ReminderKind | null {
  const until = dueAt.getTime() - now.getTime();
  if (until <= -DAY) return null; // past the due day: the overdue path takes over
  for (const n of [...REMINDER_OFFSETS].sort((a, b) => a - b)) {
    if (until <= n * DAY) return `d${n}` as ReminderKind;
  }
  return null;
}

/** Subscription ids matching `where`, per store scope (the ONE prisma site of this file's scans). */
async function scanSubscriptionIds(
  where: Prisma.StoreSubscriptionWhereInput,
  what: string
): Promise<string[]> {
  const parts = await acrossBilling(
    storeId =>
      prisma.storeSubscription.findMany({
        where: { ...(storeId ? { storeId } : {}), ...where },
        select: { id: true },
      }),
    {
      onStoreError: (storeId, err) =>
        logger.error({ err, storeId }, `[billing] ${what} scan failed`),
    }
  );
  return parts.flatMap(p => p.value.map(r => r.id));
}

/** Subscriptions with a reminder window open at `now` (one row per store). */
export async function findReminderCandidates(now: Date): Promise<string[]> {
  const horizon = new Date(now.getTime() + 7 * DAY);
  const floor = new Date(now.getTime() - DAY);
  return scanSubscriptionIds(
    {
      planCode: { notIn: [...GRANTED_PLAN_CODES, FREE_PLAN_CODE] },
      cancelAtPeriodEnd: false,
      OR: [
        { status: 'trialing', trialEndsAt: { gt: floor, lte: horizon } },
        { status: { in: ['active', 'past_due'] }, currentPeriodEnd: { gt: floor, lte: horizon } },
      ],
    },
    'reminder'
  );
}

/**
 * Trials that end in 3 to 4 days: the friendly trial mail, for EVERY shop in its trial, opened or not. The window is one day
 * wide, so the daily run meets each trial once, the day before the 3-day reminder; a missed run is not made up for. A plan
 * cancelled during the trial is included (the mail says that it ends with the trial).
 */
export async function findTrialMailCandidates(now: Date): Promise<string[]> {
  const to = addDays(now, TRIAL_RECAP_DAYS_BEFORE_END);
  return scanSubscriptionIds(
    {
      planCode: { notIn: [...GRANTED_PLAN_CODES, FREE_PLAN_CODE] },
      status: 'trialing',
      trialEndsAt: { gt: addDays(to, -1), lte: to },
    },
    'trial-mail'
  );
}

/** The trial mail of one subscription. Opt-out, confirmed address and once per store: `processLifecycleEmail`. */
export async function sendTrialMail(subscriptionId: string, now: Date): Promise<string> {
  try {
    const storeId = await getEntityStoreId('store_subscription', subscriptionId);
    if (!storeId) return 'not_found';
    // A child store is included in its parent's plan: its end is not a date the owner has to act on.
    if (!(await isBillableStoreId(storeId))) return 'child_store';
    return (await processLifecycleEmail(storeId, 'trial_recap', { now })).status;
  } catch (err) {
    if (!isStoreGoneError(err)) throw err;
    return 'store_gone';
  }
}

export type ReminderResult = { sent: false; reason: string } | { sent: true; kind: ReminderKind };

/** One reminder. A closed / removed store is skipped with a log, never thrown (it would fail the whole daily run). */
export async function sendDueReminder(
  subscriptionId: string,
  now: Date = new Date()
): Promise<ReminderResult> {
  try {
    return await sendDueReminderInner(subscriptionId, now);
  } catch (err) {
    if (!isStoreGoneError(err)) throw err;
    logger.warn(
      { subscriptionId, code: (err as { code?: string }).code },
      '[billing] store gone; reminder skipped'
    );
    return { sent: false, reason: 'store_gone' };
  }
}

async function sendDueReminderInner(subscriptionId: string, now: Date): Promise<ReminderResult> {
  const storeId = await getEntityStoreId('store_subscription', subscriptionId);
  if (!storeId) return { sent: false, reason: 'not_found' };
  // A child store is included in its parent's plan: it is never asked to pay (EBDA-FUNNEL-18).
  if (!(await isBillableStoreId(storeId))) return { sent: false, reason: 'child_store' };
  const claimed = await withStore(storeId, async tx => {
    const sub = await tx.storeSubscription.findUnique({
      where: { id: subscriptionId, storeId },
    });
    if (!sub || sub.cancelAtPeriodEnd) return null;
    const dueAt = reminderDueAt(sub);
    const kind = dueAt ? reminderKindAt(dueAt, now) : null;
    if (!dueAt || !kind) return null;
    // A trial that has ended is not announced any more: the renewal in this same daily run charges it or says what stopped. With a
    // receipt that keeps the store open it does neither: the row stays 'trialing' and no mail comes until we answer.
    if (sub.status === 'trialing' && dueAt.getTime() <= now.getTime()) return null;
    // The merchant already sent a receipt: do not ask for the money again while we check it.
    const review =
      sub.billingMethod === 'instapay' ? await receiptReview(storeId, dueAt) : undefined;
    if (review?.keepsOpen) return null;
    assertBillingReminderKind(kind);
    const { count } = await tx.billingReminder.createMany({
      data: [{ storeId, subscriptionId, dueAt, kind }],
      skipDuplicates: true,
    });
    if (count === 0) return { dup: true as const };
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: { name: true, settings: true, owner: { select: { email: true } } },
    });
    const planCode = sub.pendingPlanCode ?? sub.planCode;
    const plan = await tx.plan.findUnique({ where: { code: planCode } });
    const interval = isInterval(sub.billingInterval) ? sub.billingInterval : 'monthly';
    return { dup: false as const, sub, store, plan, dueAt, kind, interval, review };
  });
  if (!claimed) return { sent: false, reason: 'no_window' };
  if (claimed.dup) return { sent: false, reason: 'already_sent' };

  const { sub, store, plan, dueAt, kind, interval, review } = claimed;
  const lang: 'ar' | 'en' =
    (store?.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en'
      ? 'en'
      : 'ar';
  // In a trial the shared text says what happens at its end, for the way to pay that was really chosen (or none).
  const trialEnd =
    sub.status === 'trialing' ? trialEndOf({ ...sub, trialEndsAt: dueAt }) : undefined;
  // a receipt that waits but cannot keep the store open (a used reference, a transfer too old) must not hear that it does
  const trial = trialEnd && {
    ...trialEnd,
    receipt: review && { waiting: review.waiting, keepsOpen: review.keepsOpen },
  };
  const daysLeft = trial
    ? cairoDaysUntil(dueAt, now)
    : Math.max(0, Math.ceil((dueAt.getTime() - now.getTime()) / DAY));
  const dueOn = dueAt.toISOString().slice(0, 10);
  const method: 'card' | 'instapay' = sub.billingMethod === 'instapay' ? 'instapay' : 'card';
  const url = `/stores/${storeId}/billing`;
  const dueMessage = lang === 'ar' ? `موعد الدفع ${dueOn}.` : `Your payment is due on ${dueOn}.`;
  const dueTitle = lang === 'ar' ? 'تذكير بموعد الدفع' : 'Payment reminder';
  const trialTitle = lang === 'ar' ? 'التجربة قربت تخلص' : 'Your trial is ending';
  socketService.notifyStore(storeId, {
    type: 'billing_payment_due',
    title: trial ? trialTitle : dueTitle,
    message: trial ? trialEndText(trial, lang) : dueMessage,
    data: { storeId, url, dueOn, kind },
    createdAt: new Date(),
  });
  if (store?.owner?.email) {
    const charge = await chargeFor((plan && priceFor(plan, interval)) || 0);
    const support = supportContact(store.name);
    const to = store.owner.email;
    try {
      await sendUnlessSuppressed(
        () =>
          EmailService.sendSubscriptionBillingNotice(
            storeId,
            {
              kind: 'payment_due',
              to,
              storeName: store.name,
              planName: plan ? (lang === 'ar' ? plan.nameAr : plan.nameEn) : '',
              amountMinor: charge.totalMinor,
              vat: ledgerVat(charge).vat,
              billingUrl: `${config.adminUrl ?? ''}${url}`,
              dueOn,
              daysLeft,
              trial,
              method,
              cardLast4: sub.paymentMethodLast4,
              instapayHandle: method === 'instapay' ? instapayHandle() : null,
              paymentReference: sub.paymentReference,
              whatsappUrl: support.whatsappUrl,
              supportEmail: support.email,
            },
            lang
          ),
        { job: 'billing-reminder', storeId, kind }
      );
    } catch (err) {
      // A timeout or a dropped connection: the mail may have gone. It stays claimed, so it is never sent twice.
      if (isUnknownOutcomeError(err)) {
        logger.error(
          { err, storeId, kind },
          '[billing] reminder email outcome unknown; not sent again'
        );
        return { sent: false, reason: 'mail_unknown' };
      }
      // The claim was taken before the send: give it back, or this reminder is recorded as sent and never goes.
      logger.error(
        { err, storeId, kind },
        '[billing] reminder email failed; the next daily run sends it if still due'
      );
      await withStore(storeId, tx =>
        tx.billingReminder.deleteMany({ where: { storeId, subscriptionId, dueAt, kind } })
      );
      return { sent: false, reason: 'mail_failed' };
    }
  }
  return { sent: true, kind };
}

/**
 * Grace-period notice stages (Ruling BILL-NOTICE-1). Same `billing_reminders` table and unique key as the
 * payment reminders, with three more kinds: `grace_start` (InstaPay payment went overdue), `grace_d1`
 * (one day or less before the store is paused) and `suspended`. A stage is owned by WHOEVER WINS this insert,
 * and it is won BEFORE anything is sent (inside the transaction that takes the decision where there is one),
 * so a retry, a re-run or a second worker sends nothing twice. `dueAt` is the period end the grace counts from.
 */
type GraceStage = (typeof BILLING_GRACE_REMINDER_KINDS)[number];

export async function claimGraceStage(
  tx: Pick<typeof prisma, 'billingReminder'>,
  args: { storeId: string; subscriptionId: string; dueAt: Date; kind: GraceStage }
): Promise<boolean> {
  assertBillingReminderKind(args.kind);
  const { count } = await tx.billingReminder.createMany({
    data: [args],
    skipDuplicates: true,
  });
  // d1-exact-ok: prisma-lite createMany count is the inserted-row count of a single-row insert (no trigger rows)
  return count === 1;
}

type StageKey = { storeId: string; subscriptionId: string; dueAt: Date; kind: GraceStage };
type OutboxRow = StageKey & { id: string; createdAt: Date };

/*
 * `billing_reminders.notice_sent_at` is a D1-only column (platform migration 0014): it is not in the Prisma model, so the outbox
 * state is read and written with raw D1 SQL (billing-d1.ts). Off D1 (no such column) the outbox is a no-op and a stage is
 * as before: claimed, sent once.
 */
const stampSql = `UPDATE billing_reminders SET notice_sent_at = ?1
  WHERE store_id = ?2 AND subscription_id = ?3 AND due_at = ?4 AND kind = ?5 AND notice_sent_at IS NULL`;
const stampSent = async (r: StageKey, at = new Date()) =>
  (await onD1()) &&
  (await d1Run(stampSql, at.getTime(), r.storeId, r.subscriptionId, r.dueAt.getTime(), r.kind)) > 0;

/**
 * Ruling BILL-NOTICE-3 (outbox): the claim row IS the outbox entry (`notice_sent_at` NULL). Send the stage's notice, and only a
 * confirmed delivery stamps `notice_sent_at`; a run killed (or an effect that failed) between the claim and the send leaves it
 * NULL for `resendUnsentGraceNotices` to finish. At-least-once by design, deduplicated by the stamp. (No provider-side
 * idempotency key: `EmailService` and the bell take none.)
 */
export async function deliverGraceStage(stage: StageKey, effect: BillingEffect): Promise<boolean> {
  if (!(await deliverBillingEffect(effect))) return false;
  await stampSent(stage);
  return true;
}

/**
 * A claimed-but-unsent stage is re-sent only after this long (the first run is still in its send), and not forever:
 * never once it is older than RESEND_GIVE_UP_MS, nor after RESEND_MAX_ATTEMPTS resends. `created_at` is immutable.
 */
const RESEND_AFTER_MS = 5 * 60_000;
const RESEND_GIVE_UP_MS = 2 * DAY;
// pq-allow(unused-export): test seam, imported by tests/unit/billing-grace-suspension-d1.test.ts
export const RESEND_MAX_ATTEMPTS = 5;
/** How long one worker holds a row it is re-sending. */
const RESEND_LEASE_MS = 5 * 60_000;
const GRACE_STAGES = BILLING_GRACE_REMINDER_KINDS;

/**
 * BILLING-SWEEPS-1221, shadow mode: how many claimed-but-unsent grace notices `resendUnsentGraceNotices` would pick up now. The same
 * selection, read only: it takes no lease, stamps nothing and sends nothing.
 */
export async function countUnsentGraceNotices(now: Date = new Date()): Promise<number> {
  if (!(await onD1())) return 0;
  const rows = await d1All<{ n: number }>(
    `SELECT COUNT(*) AS n FROM billing_reminders
     WHERE kind IN (${GRACE_STAGES.map(() => '?').join(', ')}) AND notice_sent_at IS NULL
       AND created_at BETWEEN ? AND ? AND notice_attempts < ?
       AND (notice_lease_until IS NULL OR notice_lease_until <= ?)`,
    ...GRACE_STAGES,
    now.getTime() - RESEND_GIVE_UP_MS,
    now.getTime() - RESEND_AFTER_MS,
    RESEND_MAX_ATTEMPTS,
    now.getTime()
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Re-send every grace stage claimed but not confirmed sent (see `deliverGraceStage`). A lease (`notice_lease_until` +
 * `notice_attempts`, taken with one conditional UPDATE so exactly one worker wins) keeps two workers from re-sending the
 * same row, and the attempts cap stops a notice that keeps failing. A stage whose moment has passed (the store paid, so the
 * subscription is no longer past_due) is stamped without sending. Returns how many notices went out.
 */
export async function resendUnsentGraceNotices(now: Date = new Date()): Promise<number> {
  if (!(await onD1())) return 0;
  const found = await d1All<{
    id: string;
    store_id: string;
    subscription_id: string;
    due_at: number;
    kind: GraceStage;
    created_at: number;
    notice_attempts: number;
  }>(
    `SELECT id, store_id, subscription_id, due_at, kind, created_at, notice_attempts FROM billing_reminders
     WHERE kind IN (${GRACE_STAGES.map(() => '?').join(', ')}) AND notice_sent_at IS NULL
       AND created_at BETWEEN ? AND ? AND notice_attempts < ?
       AND (notice_lease_until IS NULL OR notice_lease_until <= ?)
     ORDER BY created_at LIMIT 200`,
    ...GRACE_STAGES,
    now.getTime() - RESEND_GIVE_UP_MS,
    now.getTime() - RESEND_AFTER_MS,
    RESEND_MAX_ATTEMPTS,
    now.getTime()
  );
  let sent = 0;
  for (const f of found) {
    const row: OutboxRow = {
      id: f.id,
      storeId: f.store_id,
      subscriptionId: f.subscription_id,
      dueAt: new Date(f.due_at),
      kind: f.kind,
      createdAt: new Date(f.created_at),
    };
    try {
      const leased = await leaseGraceStage(row.id, f.notice_attempts, now);
      if (leased !== 1) continue;
      const sub = await withStore(row.storeId, tx =>
        tx.storeSubscription.findUnique({
          where: { id: row.subscriptionId, storeId: row.storeId },
        })
      );
      // Stale = the moment has passed (the store paid). `grace_start` / `grace_d1` are only true while the row is past_due.
      // The `suspended` notice stays true after the grace-over lapse (#836) has moved the row to free / `canceled`: only a
      // payment (the row is active/trialing again) makes it stale, otherwise the merchant is never told the store paused.
      const stale =
        !sub ||
        (row.kind === 'suspended'
          ? sub.status === 'active' || sub.status === 'trialing'
          : sub.status !== 'past_due' || (await receiptReview(row.storeId, row.dueAt)).keepsOpen);
      if (stale) {
        await stampSent(row, now);
        continue;
      }
      const suspendAt = sub.nextRetryAt ?? addDays(row.dueAt, INSTAPAY_GRACE_DAYS);
      const effect: BillingEffect =
        row.kind === 'grace_start'
          ? { kind: 'grace_started', storeId: row.storeId, suspendAt }
          : row.kind === 'grace_d1'
            ? { kind: 'grace_ending', storeId: row.storeId, suspendAt }
            : { kind: 'store_suspended', storeId: row.storeId, applied: true };
      if (await deliverGraceStage(row, effect)) sent++;
    } catch (err) {
      if (!isStoreGoneError(err))
        logger.error({ err, reminderId: row.id }, '[billing] grace resend failed');
    }
  }
  return sent;
}

/**
 * Take the resend lease on one outbox row: ONE conditional UPDATE, so of any number of concurrent workers exactly one sees
 * `changes = 1`. It re-checks everything the scan filtered on (still unsent, no live lease, under the attempts cap, the
 * attempts value it read) and never touches `created_at`.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/billing-grace-suspension-d1.test.ts
export async function leaseGraceStage(
  id: string,
  attemptsSeen: number,
  now: Date
): Promise<number> {
  return d1Run(
    `UPDATE billing_reminders SET notice_lease_until = ?1, notice_attempts = notice_attempts + 1
     WHERE id = ?2 AND notice_sent_at IS NULL AND notice_attempts = ?3 AND notice_attempts < ?4
       AND (notice_lease_until IS NULL OR notice_lease_until <= ?5)`,
    now.getTime() + RESEND_LEASE_MS,
    id,
    attemptsSeen,
    RESEND_MAX_ATTEMPTS,
    now.getTime()
  );
}

/** InstaPay subscriptions in grace whose suspension is within the next day. */
export async function findGraceEndingCandidates(now: Date): Promise<string[]> {
  return scanSubscriptionIds(
    {
      status: 'past_due',
      billingMethod: 'instapay',
      nextRetryAt: { gt: now, lte: new Date(now.getTime() + DAY) },
    },
    'grace-ending'
  );
}

/** The one-day-left notice for one subscription: claim `grace_d1`, then email + bell. */
export async function sendGraceEndingNotice(
  subscriptionId: string,
  now: Date = new Date()
): Promise<ReminderResult | { sent: false; reason: string }> {
  try {
    const storeId = await getEntityStoreId('store_subscription', subscriptionId);
    if (!storeId) return { sent: false, reason: 'not_found' };
    const claimed = await withStore(storeId, async tx => {
      const sub = await tx.storeSubscription.findUnique({ where: { id: subscriptionId, storeId } });
      if (
        !sub ||
        sub.status !== 'past_due' ||
        sub.billingMethod !== 'instapay' ||
        !sub.nextRetryAt ||
        !sub.currentPeriodEnd ||
        sub.nextRetryAt.getTime() <= now.getTime() ||
        sub.nextRetryAt.getTime() - now.getTime() > DAY
      ) {
        return null;
      }
      // No "pauses tomorrow" while a waiting receipt keeps the store open, or when a rejected one moved the date.
      const review = await receiptReview(storeId, sub.currentPeriodEnd);
      if (review.keepsOpen || review.pauseAt(sub.nextRetryAt) > sub.nextRetryAt) return null;
      const won = await claimGraceStage(tx, {
        storeId,
        subscriptionId,
        dueAt: sub.currentPeriodEnd,
        kind: 'grace_d1',
      });
      return { won, suspendAt: sub.nextRetryAt, dueAt: sub.currentPeriodEnd };
    });
    if (!claimed) return { sent: false, reason: 'no_window' };
    if (!claimed.won) return { sent: false, reason: 'already_sent' };
    await deliverGraceStage(
      { storeId, subscriptionId, dueAt: claimed.dueAt, kind: 'grace_d1' },
      { kind: 'grace_ending', storeId, suspendAt: claimed.suspendAt }
    );
    return { sent: true, kind: 'd1' };
  } catch (err) {
    if (!isStoreGoneError(err)) throw err;
    return { sent: false, reason: 'store_gone' };
  }
}
