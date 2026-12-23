/**
 * Where a manually paid period starts (audit M2). Pure; moved out of account.service.ts so the proration seam
 * (`quoteManualPlanChange`, PLAN-AI-1) can use it without importing the billing service.
 */
import { addDays, addIntervalAnchored, type BillingInterval } from './period';

/** When the payment of a live subscription is (or was) due; null = canceled or granted, nothing is due. */
export function paymentDueAt(sub: {
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}): Date | null {
  if (sub.status === 'trialing') return sub.trialEndsAt ?? sub.currentPeriodEnd;
  return sub.status === 'active' || sub.status === 'past_due' ? sub.currentPeriodEnd : null;
}

/**
 * Ruling RECEIPT-PERIOD-START-1: the most waiting days a merchant pays for. A longer wait is our own slowness and costs the
 * merchant nothing; it also keeps every new period (a month or more) from being over at the approval.
 */
export const MAX_PAID_WAITING_DAYS = 7;

/**
 * Where a manually paid period starts (audit M2): never before the time the store
 * already has. Paying early (reminders start 7 days ahead) starts at the current period
 * end; paying during the trial starts at the trial end; paying late, or from canceled,
 * starts now. Ruling RECEIPT-PERIOD-START-1: `stayedOpen` (`receiptWaitedOpen`) = the store was open while the receipt
 * waited, so a late period starts at the old due date and the waiting days are paid days, at most MAX_PAID_WAITING_DAYS of them.
 * Pure: unit-tested and mutation-checked.
 */
export function manualPeriodFor(
  sub: {
    status: string;
    trialEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    billingAnchorDay?: number | null;
  } | null,
  interval: BillingInterval,
  now: Date,
  stayedOpen = false
): { periodStart: Date; periodEnd: Date } {
  let start = now;
  const dueAt = sub && paymentDueAt(sub);
  if (stayedOpen && dueAt && dueAt <= now) {
    const earliest = addDays(now, -MAX_PAID_WAITING_DAYS);
    start = dueAt > earliest ? dueAt : earliest;
  } else if (sub?.status === 'trialing' && sub.trialEndsAt && sub.trialEndsAt > now) {
    start = sub.trialEndsAt;
  } else if (
    (sub?.status === 'active' || sub?.status === 'past_due') &&
    sub.currentPeriodEnd &&
    sub.currentPeriodEnd > now
  ) {
    start = sub.currentPeriodEnd;
  }
  // clamp from the cycle's anchor day (M-125); a store with none yet anchors on this period's start
  // The anchor only continues a LIVE cycle (the period starts where the previous one ended). A period that starts
  // now (lapsed / canceled / first payment) begins a new cycle on its own day, whatever an old anchor says.
  const continuesCycle =
    !!sub?.currentPeriodEnd &&
    start.getTime() === sub.currentPeriodEnd.getTime() &&
    sub.status !== 'trialing';
  return {
    periodStart: start,
    periodEnd: addIntervalAnchored(
      start,
      interval,
      continuesCycle ? (sub?.billingAnchorDay ?? start.getUTCDate()) : start.getUTCDate()
    ),
  };
}
