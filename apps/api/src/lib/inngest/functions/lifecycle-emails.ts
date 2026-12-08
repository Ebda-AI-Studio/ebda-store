import type { JobDef } from '../../jobs/types';
import {
  LIFECYCLE_DELAY_DAYS,
  TRIAL_RECAP_DAYS_BEFORE_END,
  type LifecycleEmailKind,
} from '@ebda/shared';
import logger from '../../logger';
import { storeActiveForJob } from '../../jobs/store-db';
import { inngest } from '../client';
import { getEnrollment, processLifecycleEmail } from '../../../services/lifecycle-emails.service';

/**
 * Self-serve lifecycle emails (growth strategy 3.4). EVENT-DRIVEN, no cron (Ruling INNGEST-BUDGET-1:
 * the cron budget is full): one run per self-serve store, started by `store/went-live`,
 * that SLEEPS (`step.sleepUntil`, durable across deploys) to each due time, then re-reads the real
 * state in `processLifecycleEmail` and sends only if the step is still undone. Cost per store is about
 * 12 executions once, not a tick a day for every store.
 *
 * Days count from the moment the owner opens the shop, not from its creation: these mails speak about an open shop, and a
 * shop that was still closed on day 1 used to lose the whole series.
 *
 *   day 1  no product yet           -> add_products
 *   day 3  payment or shipping unset -> payment_shipping
 *   day 5  no order yet              -> test_order
 *   day 7                            -> share_link
 *   trial end - 4 days, still trialing -> trial_recap (the daily billing reminders cover days 3, 1, 0)
 *
 * The first-order referral ask is the second function below (`order/created`).
 * Idempotent per (store, kind) through the `store_lifecycle_emails` row; a retry re-runs a step
 * harmlessly. Concurrency is not limited here: a sleeping run holds no worker, and the hobby plan
 * cap (5) is what `inngest-plan-limits.test.ts` guards.
 */
const DAY = 86_400_000;

const SETUP = ['add_products', 'payment_shipping', 'test_order', 'share_link'] as const;

/** No two timed mails are due closer together than this, so one that runs late never shares a day with the next. */
const GAP = 2 * DAY;

/**
 * Every timed mail in the order it is due. The trial mail has a fixed date, the setup mails count from the opening: a setup mail
 * that would come too close to the trial mail moves to after it, and the ones behind it move along.
 */
function schedule(
  start: number,
  trialEndsAt: string | null
): Array<{ kind: LifecycleEmailKind; at: number }> {
  const recap = trialEndsAt
    ? new Date(trialEndsAt).getTime() - TRIAL_RECAP_DAYS_BEFORE_END * DAY
    : null;
  const out: Array<{ kind: LifecycleEmailKind; at: number }> = [];
  let moved = 0;
  for (const kind of SETUP) {
    let at = start + LIFECYCLE_DELAY_DAYS[kind] * DAY + moved;
    if (recap !== null && Math.abs(at - recap) < GAP) {
      moved += recap + GAP - at;
      at = recap + GAP;
    }
    out.push({ kind, at });
  }
  if (recap !== null) out.push({ kind: 'trial_recap', at: recap });
  return out.sort((a, b) => a.at - b.at);
}

/** Reasons that mean "stop the whole sequence for this store". */
const STOP = new Set(['opted_out', 'store_not_active', 'store_missing', 'not_self_serve']);

const lifecycleEmailsFn = inngest.createFunction(
  {
    id: 'lifecycle-emails',
    name: 'Lifecycle emails: setup nudges + trial recap (sleeps between steps)',
    retries: 3,
    triggers: [{ event: 'store/went-live' }],
  },
  async ({ event, step }) => {
    const { storeId, liveAt } = (event.data ?? {}) as { storeId?: string; liveAt?: string };
    if (!storeId) {
      logger.warn('[lifecycle-emails] fired without storeId - skipping');
      return { skipped: 'missing-id' };
    }
    const enrollment = await step.run('load-enrollment', () => getEnrollment(storeId));
    if (!enrollment) return { skipped: 'not-self-serve' };
    // A run that started before the series began at go-live has no `liveAt` and keeps its dates.
    const start = new Date(liveAt ?? enrollment.createdAt).getTime();

    for (const { kind, at } of schedule(start, enrollment.trialEndsAt)) {
      const dueAt = new Date(at);
      await step.sleepUntil(`wait-${kind}`, dueAt);
      if (
        !(await step.run(`check-store-${kind}`, () =>
          storeActiveForJob(storeId, 'lifecycle-emails')
        ))
      )
        return { stoppedAt: kind, reason: 'store_not_active' };
      const r = await step.run(`send-${kind}`, () =>
        processLifecycleEmail(storeId, kind, { dueAt })
      );
      if (r.status === 'skipped' && STOP.has(r.reason))
        return { stoppedAt: kind, reason: r.reason };
      if (r.status === 'ignored') return { stoppedAt: kind, reason: r.reason };
    }
    return { done: true };
  }
);

const firstOrderFn = inngest.createFunction(
  {
    id: 'lifecycle-first-order',
    name: 'Lifecycle emails: first order -> referral ask',
    retries: 3,
    concurrency: { limit: 2 },
    triggers: [{ event: 'order/created' }],
  },
  async ({ event, step }) => {
    const { storeId, orderId } = (event.data ?? {}) as { storeId?: string; orderId?: string };
    if (!storeId || !orderId) return { skipped: 'missing-ids' };
    return step.run('first-order', () =>
      processLifecycleEmail(storeId, 'first_order', { orderId })
    );
  }
);

export const lifecycleEmails: JobDef = lifecycleEmailsFn;
export const lifecycleFirstOrder: JobDef = firstOrderFn;
