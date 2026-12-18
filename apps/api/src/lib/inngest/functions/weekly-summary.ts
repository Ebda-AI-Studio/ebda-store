import type { JobDef } from '../../jobs/types';
import { allStoresDirectory } from '../../jobs/store-db';
import logger from '../../logger';
import { inngest } from '../client';
import { pruneWeeklyClaims, processWeeklySummary } from '../../../services/weekly-summary.service';

/**
 * Weekly summary email to the shop owner (register row 3263), Saturdays 09:00 Cairo (Egypt's week starts on Saturday). The run
 * lists the ACTIVE stores (a closed or suspended store is not even visited); each store is its own step and its own try/catch, so
 * one store failing - a broken read, a mail error - is counted and logged and never fails the run or the stores after it.
 * Whether a store gets a mail (first delivered order, something to report, opt-out, once per week) is decided in
 * `processWeeklySummary`; the cron weekday is written as 6 (Saturday), which `cron-expr.ts` turns into the Cloudflare name `SAT`
 * (a numeric weekday means something else on Cloudflare: 1 = Sunday, 0 rejected).
 */
type StoreOutcome = 'sent' | 'skipped' | 'duplicate' | 'failed' | 'later' | 'error';

/** One store, never throws. */
async function summariseStore(storeId: string, now?: Date): Promise<StoreOutcome> {
  try {
    return (await processWeeklySummary(storeId, { now })).status;
  } catch (err) {
    logger.error({ err, storeId }, '[weekly-summary] store failed; the run goes on');
    return 'error';
  }
}

export const weeklySummaryCron: JobDef = inngest.createFunction(
  {
    id: 'weekly-summary-cron',
    name: 'Weekly summary email to the shop owner',
    retries: 1,
    concurrency: { limit: 1 },
    triggers: [{ cron: 'TZ=Africa/Cairo 0 9 * * 6' }],
  },
  async ({ event, step }) => {
    const stores = await step.run('list-stores', () =>
      // EVERY store, DO stores included (`allStoresDirectory`): the job's run hides DO stores from `storeDirectory`, and in
      // production every store is one (ALL_STORES_JOBS in lib/jobs/job-data.ts), so the plain directory visits none.
      allStoresDirectory(event, s => s.status === 'active').then(list =>
        list.map(s => ({ id: s.id }))
      )
    );
    const counts: Record<StoreOutcome, number> = {
      sent: 0,
      skipped: 0,
      duplicate: 0,
      failed: 0,
      later: 0,
      error: 0,
    };
    for (const store of stores) {
      const outcome = await step.run(`summary-${store.id}`, () => summariseStore(store.id));
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    const pruned = await step.run('prune-claims', () => pruneWeeklyClaims());
    logger.info({ stores: stores.length, ...counts, pruned }, 'weekly-summary: done');
    return { stores: stores.length, ...counts };
  }
);
