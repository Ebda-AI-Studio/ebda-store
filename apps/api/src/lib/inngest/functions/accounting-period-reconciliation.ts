import type { JobDef } from '../../jobs/types';
import { withStore, storeDirectory } from '@ebda/database';
import { storeFilter } from '../../jobs/store-scope';
import logger from '../../logger';
import { inngest } from '../client';
import { sendAlert } from '../../../services/alerts.service';
import { storeMoney } from '../../repo-factory';
import { featureService } from '../../../services/feature.service';
import { netRevenue } from '../../../services/revenue.service';

import { REGION } from '@ebda/shared';
/**
 * Cross-check: SUM(Order.total where paymentStatus='paid' AND createdAt in last 24h)
 * MUST equal SUM(JournalLine.credit where account.code IN ('4000','4010','4020','2100')
 * AND postedAt in same window) per store. If they diverge, the GL has missed
 * a post — fire P0 alert.
 *
 * Before the check it re-posts posted expenses / adjustments / PO receipts that lack a journal entry (ACCT-AUDIT-5).
 *
 * Runs at 01:30 Cairo (`TZ=` cron), after daily-close.
 */
export const accountingPeriodReconciliation: JobDef = inngest.createFunction(
  {
    id: 'accounting-period-reconciliation',
    name: 'Accounting period reconciliation',
    retries: 2,
    concurrency: { limit: 1 },
    triggers: [{ cron: `TZ=${REGION.timezone} 30 1 * * *` }],
  },
  async ({ event, step }) => {
    // One window for the whole run: `now` is fixed in a step so a replay uses the same cutoff for
    // the ops and GL sides (a per-replay cutoff made them disagree and raised false drift).
    const sinceIso = await step.run('window', () =>
      new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    );
    const since = new Date(sinceIso);

    const stores = await step.run('list-stores', () =>
      // `stores` is under RLS: a cron lists stores through the directory definer.
      storeDirectory(storeFilter(event, s => s.accountingEnabled)).then(list =>
        list.map(s => ({ id: s.id, slug: s.slug, name: s.name }))
      )
    );

    let drifts = 0;
    let reposted = 0;
    for (const store of stores) {
      // ACCT-AUDIT-5: the sales cross-check below cannot see a missing expense / adjustment / PO journal, so first heal them:
      // re-post every posted source row that has no entry (idempotent, so a run with nothing missing posts nothing). The
      // expense journals follow the `accounting.expenses` switch, so turning it back on back-fills what was skipped.
      const healed = await step.run(`repost-${store.id}`, async () => {
        const money = await storeMoney(store.id);
        if (!money) return 0; // a Postgres store posts through its own job path; this sweep is for the DO ledger
        const includeExpenses = await featureService.isFeatureEnabled(
          store.id,
          'accounting.expenses'
        );
        const r = await money.journalRepostMissing({ includeExpenses });
        return r.expenses + r.stockAdjustments + r.purchaseOrders;
      });
      if (healed > 0) {
        reposted += healed;
        logger.warn(
          { storeId: store.id, healed },
          'accounting-period-reconciliation: re-posted journals whose trigger was lost'
        );
      }

      // PORTED (Ruling CF-JOBS-4): the operational total and the GL credits both follow the store's backend.
      // REVENUE-DEF-1: the operational side is the ONE revenue definition, paid-only, gross of partial refunds (the GL credits
      // below are gross of a partial adjustment). The old filter already required payment_status paid and excluded status
      // cancelled/refunded; the real changes are the soft-delete filter, awaiting_payment_confirmation, and payment_status
      // `refunded` (a delivered order whose payment was refunded stayed on BOTH sides, so a sale journal that never reversed raised
      // no drift: STORE-QA-7). The step id is versioned (`ops-v2`): this step's result changed shape from `{ _sum }` to
      // `{ revenue, orders }`, and a run in flight would otherwise replay the memoized old shape.
      const ops = await step.run(`ops-v2-${store.id}`, () =>
        netRevenue(store.id, { from: since, paidOnly: true, gross: true })
      );

      const gl = await step.run(`gl-${store.id}`, async () => {
        const money = await storeMoney(store.id);
        if (money) return (await money.periodGlCredits({ sinceMs: since.getTime() })).total;
        const rows = await withStore(
          store.id,
          tx => tx.$queryRaw<{ total: bigint }[]>`
            SELECT COALESCE(SUM(l.credit), 0) AS total
            FROM public.journal_lines l
            JOIN public.journal_entries e ON e.id = l.entry_id
            JOIN public.accounts a       ON a.id = l.account_id
            WHERE e.store_id = ${store.id}
              AND e.status = 'posted'
              AND e.posted_at >= ${since}
              AND a.code IN ('4000', '4010', '4020', '2100')
          `
        );
        return Number(rows[0].total);
      });

      const opsTotal = Number(ops?.revenue);
      const drift = opsTotal - gl;
      // A non-finite figure (a replayed step result of an unexpected shape) must ALERT, never compare false and skip the store.
      if (!Number.isFinite(drift) || Math.abs(drift) > 0) {
        drifts += 1;
        await step.run(`alert-${store.id}`, () =>
          sendAlert({
            level: 'p0',
            scope: 'store',
            store: { id: store.id, name: store.name, slug: store.slug ?? undefined },
            source: 'cron.accounting-period-reconciliation',
            title: `GL/operational drift — ${store.name}`,
            body: `Store ${store.slug}: Orders.total=${opsTotal} piastres, GL credits=${gl} piastres, drift=${drift}`,
          })
        );
      }
    }

    logger.info(
      { stores: stores.length, drifts, reposted },
      'accounting-period-reconciliation completed'
    );
    return { stores: stores.length, drifts, reposted };
  }
);
