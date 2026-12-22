import type { JobDef, JobStep } from '../../jobs/types';
import {
  LIFECYCLE_DELAY_DAYS,
  TRIAL_RECAP_DAYS_BEFORE_END,
  type LifecycleEmailKind,
} from '@ebda/shared';
import logger from '../../logger';
import { storeActiveForJob } from '../../jobs/store-db';
import { inngest } from '../client';
import {
  getEnrollment,
  processLifecycleEmail,
  type LifecycleResult,
} from '../../../services/lifecycle-emails.service';

/**
 * Self-serve lifecycle emails (growth strategy 3.4). EVENT-DRIVEN, no cron (Ruling INNGEST-BUDGET-1:
 * the cron budget is full): one run per store, started by `store/went-live` (whoever opened it),
 * that SLEEPS (`step.sleepUntil`, durable across deploys) to each due time, then re-reads the real
 * state in `processLifecycleEmail` and sends only if the step is still undone. Cost per store is about
 * 12 executions once, not a tick a day for every store.
 *
 * Days count from the moment the shop is opened, not from its creation: these mails speak about an open shop, and a
 * shop that was still closed on day 1 used to lose the whole series.
 *
 *   day 1  no product yet           -> add_products
 *   day 3  payment or shipping unset -> payment_shipping
 *   day 5  no order yet              -> test_order
 *   day 7                            -> share_link
 *
 * The trial mail (`trial_recap`) is NOT part of this run: a shop that never opened gets it too, so the daily billing run sends
 * it (billing-renewal.ts). The first-order referral ask is the second function below (`order/created`).
 * Idempotent per (store, kind) through the `store_lifecycle_emails` row; a retry re-runs a step
 * harmlessly. Concurrency is not limited here: a sleeping run holds no worker, and the hobby plan
 * cap (5) is what `inngest-plan-limits.test.ts` guards.
 */
const DAY = 86_400_000;

const SETUP = ['add_products', 'payment_shipping', 'test_order', 'share_link'] as const;

/**
 * No setup mail is due closer than this to the next one or to the trial mail. The trial mail goes out with the daily run in the
 * 24 hours after its date, so two days keep them on different days.
 */
const GAP = 2 * DAY;

/**
 * The setup mails count from the opening: one that would come too close to the trial mail moves to after it, and the ones behind
 * it move along.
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
  return out;
}

/** Reasons that mean "stop the whole sequence for this store". */
const STOP = new Set(['opted_out', 'store_not_active']);

/**
 * While the platform switch cannot be read, or the mail cannot be queued: ask again every 3 hours, for a day. After that the
 * mail is too late anyway.
 */
const AGAIN_MS = 3 * 60 * 60 * 1000;
const AGAIN_MAX = 8;

async function sendOrAskAgain(
  step: Pick<JobStep, 'run' | 'sleep'>,
  id: string,
  send: () => Promise<LifecycleResult>
): Promise<LifecycleResult> {
  let r = await step.run(id, send);
  for (let n = 1; (r.status === 'later' || r.status === 'failed') && n <= AGAIN_MAX; n++) {
    await step.sleep(`${id}-wait-${n}`, AGAIN_MS);
    r = await step.run(`${id}-again-${n}`, send);
  }
  return r;
}

const lifecycleEmailsFn = inngest.createFunction(
  {
    id: 'lifecycle-emails',
    name: 'Lifecycle emails: setup nudges (sleeps between steps)',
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
    if (!enrollment) return { skipped: 'store-missing' };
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
      const r = await sendOrAskAgain(step, `send-${kind}`, () =>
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
    name: 'Lifecycle emails: first order -> open it; first delivered -> referral ask',
    retries: 3,
    concurrency: { limit: 2 },
    triggers: [{ event: 'order/created' }, { event: 'order/delivered' }],
  },
  async ({ event, step }) => {
    const { storeId, orderId } = (event.data ?? {}) as { storeId?: string; orderId?: string };
    if (!storeId || !orderId) return { skipped: 'missing-ids' };
    // An order that is delivered gets the referral ask (once per shop); a new order gets the "open it" mail.
    const delivered = event.name === 'order/delivered';
    return sendOrAskAgain(step, delivered ? 'first-delivered' : 'first-order', () =>
      processLifecycleEmail(storeId, delivered ? 'first_delivered' : 'first_order', { orderId })
    );
  }
);

export const lifecycleEmails: JobDef = lifecycleEmailsFn;
export const lifecycleFirstOrder: JobDef = firstOrderFn;
