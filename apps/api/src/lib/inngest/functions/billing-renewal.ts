import type { JobDef } from '../../jobs/types';
import { inngest } from '../client';
import {
  expireStaleCheckouts,
  findDueSubscriptionIds,
  renewSubscription,
  runBillingSweeps,
} from '../../../services/billing/subscription-billing.service';
import { resolveSweepsMode } from '../../../services/billing/billing-cycle-runs';
import { remindTeamOfWaitingReceipts } from '../../../services/billing/receipt-hold';
import {
  findGraceEndingCandidates,
  findReminderCandidates,
  findTrialMailCandidates,
  sendDueReminder,
  sendGraceEndingNotice,
  sendTrialMail,
} from '../../../services/billing/reminders.service';
import logger from '../../logger';

/**
 * Daily subscription billing cycle (SP5 task 3 + signup funnel) — 04:00 UTC
 * (06:00/07:00 Cairo).
 *
 * 1. Reminders (7/3/1 days before and on the due day) — one `billing_reminders`
 *    row per (subscription, due date, kind), so a re-run sends nothing twice.
 * 1b. Grace notices (Ruling BILL-NOTICE-1): grace start, 1 day before suspension and suspension are each
 *    claimed once per stage in `billing_reminders` BEFORE the email/bell goes out.
 * 2. Renewals: card subscriptions are charged on the due day (dunning on
 *    failure); InstaPay subscriptions go past_due on the due day and the store is
 *    suspended after the grace period (INSTAPAY_GRACE_DAYS); cancel-at-period-end
 *    is finalised. `findDueSubscriptionIds` returns whatever needs attention and
 *    `renewSubscription` does one subscription. Each subscription is its own
 *    `step.run`, so one merchant's failure never blocks the rest and Inngest
 *    retries only that step.
 * 3. The friendly trial mail, 4 days before a trial ends (`trial_recap`). Last, and a failure is only logged: a mail never
 *    stops a renewal.
 *
 * Safe to re-run at any time (manual backfill, Inngest retry, double
 * delivery): the charge's idempotency key `sub:<id>:<periodEnd ISO>` (retries
 * `…:retry<n>`, trial end `…:trial-end:…`) is claimed in `billing_events` BEFORE
 * the gateway is called, so a second run finds the key taken and skips; the
 * no-money transitions (overdue, suspension) are compare-and-set. The provider
 * call happens inside the step but outside any DB transaction.
 */
export const billingRenewalDaily: JobDef = inngest.createFunction(
  {
    id: 'billing-renewal-daily',
    name: 'Daily subscription reminders, renewals + dunning',
    retries: 2,
    concurrency: { limit: 1 },
    triggers: [{ cron: '0 4 * * *' }],
  },
  async ({ step }) => {
    const nowIso = await step.run('resolve-now', async () => new Date().toISOString());
    const expired = await step.run('expire-stale-checkouts', () =>
      expireStaleCheckouts(new Date(nowIso))
    );
    const reminderIds = await step.run('find-reminders', () =>
      findReminderCandidates(new Date(nowIso))
    );
    let reminders = 0;
    for (const id of reminderIds) {
      const r = await step.run(`remind-${id}`, () => sendDueReminder(id, new Date(nowIso)));
      if (r.sent) reminders++;
    }
    // Ruling BILL-NOTICE-1: one day before an unpaid InstaPay store is paused (grace start + suspension
    // notices are claimed inside the renewal step below).
    const graceIds = await step.run('find-grace-ending', () =>
      findGraceEndingCandidates(new Date(nowIso))
    );
    for (const id of graceIds) {
      const r = await step.run(`grace-ending-${id}`, () =>
        sendGraceEndingNotice(id, new Date(nowIso))
      );
      if (r.sent) reminders++;
    }
    // RECEIPT-KEEPS-SHOP-OPEN-1: a waiting receipt keeps the store open, so our team is told every day until it is answered.
    const receiptsWaiting = await step.run('remind-team-receipts', () =>
      remindTeamOfWaitingReceipts(new Date(nowIso))
    );
    // BILLING-SWEEPS-1221 (register row 3504): the six daily sweeps (stuck charges, free-month grants, plan tiers, gateway reversals,
    // grace-notice resend, add-on renewal) run ONCE here, before the due list is read (a settled stuck charge, a granted month or a
    // booked reversal moves who is due today). `BILLING_SWEEPS_MODE` = off | shadow | live, default shadow (plan
    // docs/plans/2026-12-21-billing-cycle-caller.md): shadow only counts and writes its own run row; live needs a separate yes from Ahmad.
    // A failing step never blocks the renewals below (M13): the error is logged and the day goes on.
    const sweeps = await step.run('billing-sweeps', async () => {
      try {
        return await runBillingSweeps(
          new Date(nowIso),
          undefined,
          resolveSweepsMode(process.env.BILLING_SWEEPS_MODE)
        );
      } catch (err) {
        logger.error({ err }, '[billing] daily sweeps step failed');
        return null;
      }
    });
    const ids = await step.run('find-due', () => findDueSubscriptionIds(new Date(nowIso)));
    const results: Array<{ id: string; action: string }> = [];
    for (const id of ids) {
      const r = await step.run(`renew-${id}`, async () => {
        const out = await renewSubscription(id, new Date(nowIso));
        return { id, action: out.action };
      });
      results.push(r);
    }
    let trialIds = await step.run('find-trial-mails', () =>
      findTrialMailCandidates(new Date(nowIso))
    );
    let trialMails = 0;
    // 'later' = the platform switch of these mails could not be read: asked again an hour later, 3 times, all on this day.
    for (let round = 0; trialIds.length > 0 && round <= 3; round++) {
      if (round > 0) await step.sleep(`trial-mail-wait-${round}`, '1h');
      const again = round > 0 ? `-again-${round}` : '';
      const later: string[] = [];
      for (const id of trialIds) {
        try {
          const r = await step.run(`trial-mail-${id}${again}`, () =>
            sendTrialMail(id, new Date(nowIso))
          );
          if (r === 'sent') trialMails++;
          if (r === 'later') later.push(id);
        } catch (err) {
          logger.error({ err, subscriptionId: id }, '[billing] trial mail failed');
        }
      }
      trialIds = later;
    }
    return {
      examined: ids.length,
      expiredCheckouts: expired,
      reminders,
      sweeps,
      receiptsWaiting,
      results,
      trialMails,
    };
  }
);
