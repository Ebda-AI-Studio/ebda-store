import type { JobDef } from '../../jobs/types';
import { inngest } from '../client';
import { closedStorePurgePorts } from '../../closed-store-purge-adapters';
import { purgeIsLive, runClosedStorePurge } from '../../closed-store-purge';
import { sendAlert } from '../../../services/alerts.service';
import logger from '../../logger';

const CONTINUE_EVENT = 'closed-store-purge/continue';

/**
 * Closed-store purge (Ruling NZ-D15B, plan N-24), daily. HELD: always a dry run (`PURGE_HELD`). Once lifted, a dry run unless `CLOSED_STORE_PURGE_LIVE=true` AND the date is on or after
 * PURGE_DRY_RUN_UNTIL (30 days after the ruling): it then exports + verifies but wipes nothing. Live, it wipes only stores that are
 * past their retention clock, were noticed NOTICE_DAYS ago, and whose archive read back identical. Every abort is a P1 alert.
 * One idempotent unit, no `step.run`; a failure of one store never stops the next (the core catches per store).
 * One run takes one page of closed stores. When more remain it says so and queues the next run. A follow-up that cannot be queued
 * raises a P1 and ends the night; it must NOT throw: the queue would repeat this run from its old start, and because wiped stores
 * have left the list, the repeat would wipe a second page the same night.
 */
export const closedStorePurge: JobDef = inngest.createFunction(
  {
    id: 'closed-store-purge',
    name: 'Purge closed stores past retention (export, verify, wipe; dry run by default)',
    retries: 1,
    concurrency: { limit: 1 },
    triggers: [{ cron: '17 2 * * *' }, { event: CONTINUE_EVENT }],
  },
  async ({ event, step }) => {
    const now = Date.now();
    const live = purgeIsLive(process.env, now);
    const { results, next, acted } = await runClosedStorePurge(closedStorePurgePorts(), {
      now,
      live,
      after: event.data?.after ?? null,
      acted: event.data?.acted ?? 0,
    });
    const tally = results.reduce<Record<string, number>>(
      (m, r) => ((m[r.outcome] = (m[r.outcome] ?? 0) + 1), m),
      {}
    );
    logger.info({ live, stores: results.length, tally }, '[closed-store-purge] run');
    if (next) {
      logger.warn(
        { live, after: next },
        '[closed-store-purge] not finished: more closed stores remain'
      );
      try {
        await step.sendEvent('continue', { name: CONTINUE_EVENT, data: { after: next, acted } });
      } catch (err) {
        logger.error({ err, after: next }, '[closed-store-purge] follow-up run not queued');
        await sendAlert({
          level: 'p1',
          source: 'cron.closed-store-purge',
          scope: 'platform',
          title: 'Closed-store purge stopped before the end of the list',
          body: 'The follow-up run could not be queued, so the closed stores after this page were not looked at tonight. Nothing is lost: the next night starts from the beginning.',
          context: { live, stores: results.length },
        }).catch(() => undefined);
      }
    }
    // stores a live night held back because it had reached its limit of wipes and notices; the next night takes them
    const held = live
      ? (tally.dry_run_verified ?? 0) +
        (tally.dry_run_resume_paused ?? 0) +
        (tally.notice_would_send ?? 0)
      : 0;
    if (held > 0)
      logger.warn({ held }, '[closed-store-purge] nightly limit reached, due stores wait');
    return { live, tally, held, done: next === null && held === 0 };
  }
);
