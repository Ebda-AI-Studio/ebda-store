import type { JobDef } from '../../jobs/types';
import { withStore, storeDirectory } from '@ebda/database';
import logger from '../../logger';
import { inngest } from '../client';
import { storeFilter } from '../../jobs/store-scope';
import { sendAlert } from '../../../services/alerts.service';
import { alertCodParked, alertCodRepost } from '../../accounting/cod-repost-alerts';
import {
  alertHeldRefunds,
  alertRefundOvercharge,
  alertRefundSweepIncomplete,
  OVERCHARGE_ALERT_SHOWN,
} from '../../accounting/refund-overcharge-alerts';
import { storeMoney, storeStock } from '../../repo-factory';

import { REGION } from '@ebda/shared';
/**
 * Nightly trial-balance integrity scan. For every store with accounting
 * enabled, sum SUM(DR) and SUM(CR) across ALL posted journal lines. If they
 * diverge by any amount, fire a P0 Telegram alert — the GL has drifted.
 *
 * Runs at 01:00 Cairo (`TZ=` cron; Egypt observes DST).
 */
export const accountingDailyClose: JobDef = inngest.createFunction(
  {
    id: 'accounting-daily-close',
    name: 'Accounting daily close',
    retries: 2,
    concurrency: { limit: 1 }, // serialize across all stores
    triggers: [{ cron: `TZ=${REGION.timezone} 0 1 * * *` }], // 01:00 Cairo (DST-aware via TZ=)
  },
  async ({ event, step }) => {
    // FORCE RLS: cross-tenant cron — use withRlsBypass to enumerate stores.
    const stores = await step.run('list-stores-with-accounting', () =>
      // `stores` is under RLS: a cron lists stores through the directory definer.
      storeDirectory(storeFilter(event, s => s.accountingEnabled)).then(list =>
        list.map(s => ({ id: s.id, name: s.name, slug: s.slug }))
      )
    );

    let drifts = 0;
    for (const store of stores) {
      const result = await step.run(`drift-${store.id}`, async () => {
        // Cross-tenant cron — no tenant context on this connection.
        // RLS on journal_entries/journal_lines would filter every read
        // to 0 rows. Read each store in its own scope for accurate sums.
        // PORTED (Ruling CF-JOBS-4): a store on its Durable Object sums its own posted ledger there.
        const money = await storeMoney(store.id);
        if (money) {
          const t = await money.trialBalance();
          return { dr: t.debit, cr: t.credit, drift: t.debit - t.credit };
        }
        const sums = await withStore(
          store.id,
          tx => tx.$queryRaw<{ total_debit: bigint; total_credit: bigint }[]>`
            SELECT
              COALESCE(SUM(l.debit), 0)  AS total_debit,
              COALESCE(SUM(l.credit), 0) AS total_credit
            FROM public.journal_lines l
            JOIN public.journal_entries e ON e.id = l.entry_id
            WHERE e.store_id = ${store.id} AND e.status = 'posted'
          `
        );
        const dr = Number(sums[0].total_debit);
        const cr = Number(sums[0].total_credit);
        return { dr, cr, drift: dr - cr };
      });

      if (result.drift !== 0) {
        drifts += 1;
        await step.run(`alert-${store.id}`, () =>
          sendAlert({
            level: 'p0',
            scope: 'store',
            store: { id: store.id, name: store.name, slug: store.slug ?? undefined },
            source: 'cron.accounting-daily-close',
            title: `Trial balance drift — ${store.name}`,
            body: `Store ${store.slug}: DR=${result.dr} CR=${result.cr} (drift ${result.drift} piastres)`,
          })
        );
      }

      // Courier remittance lines an import booked but could not post (a failed posting): post them now, idempotent and
      // bounded per store (Ruling PAYOUT-COD-1). A line that is still not in the ledger is alerted, never dropped.
      await step.run(`cod-repost-${store.id}`, async () => {
        const stock = await storeStock(store.id);
        if (!stock) return null;
        const r = await stock.repostCodRemittances();
        await alertCodRepost({ id: store.id, name: store.name, slug: store.slug ?? undefined }, r);
        return r;
      });

      // Receipts still parked on 2170 whose order is now paid: apply them (idempotent by ledger recompute); what an order's
      // open 1020 cannot absorb stays parked and is reported when it changed (Rule 19).
      await step.run(`cod-parked-sweep-${store.id}`, async () => {
        const stock = await storeStock(store.id);
        if (!stock) return null;
        const r = await stock.sweepCodUnappliedReceipts();
        await alertCodParked({ id: store.id, name: store.name, slug: store.slug ?? undefined }, r);
        return r;
      });
    }

    // Refund-over-charge reconcile (MONEY-FACT-STORE-1 follow-up, canon M13): EVERY store, accounting on or off (it reads
    // payments and orders, never the ledger). Pages P1 only for a NEW or CHANGED overshoot; an unchanged one is only counted
    // in the digest line below. Never throws: a failed step or alert is logged and the close carries on.
    const allStores = await step.run('list-stores-for-refund-sweep', () =>
      storeDirectory(storeFilter(event)).then(list =>
        list.map(s => ({ id: s.id, name: s.name, slug: s.slug }))
      )
    );
    let overOpen = 0;
    let overNew = 0;
    let overCapped = 0;
    // stores whose sweep errored, threw or never ran: unknown is not empty, they are named in ONE alert below
    const incompleteStores: string[] = [];
    for (const store of allStores) {
      const r = await step.run(`refund-overcharge-${store.id}`, async () => {
        try {
          const money = await storeMoney(store.id);
          if (!money) return null;
          const out = await money.refundOverchargeSweep();
          if (out.errors.length > 0 || out.capped)
            logger.warn(
              { storeId: store.id, errors: out.errors.slice(0, 5), capped: out.capped },
              'refund-overcharge sweep incomplete'
            );
          return {
            found: out.found,
            changed: out.changed.length,
            shown: out.changed.slice(0, OVERCHARGE_ALERT_SHOWN),
            held: out.held ?? [],
            incomplete: out.errors.length > 0,
            capped: out.capped,
          };
        } catch (err) {
          logger.warn({ err, storeId: store.id }, 'refund-overcharge sweep failed');
          return null;
        }
      });
      if (!r) {
        incompleteStores.push(store.id);
        continue;
      }
      // A step of its own: the store already remembers the finding as reported, so the page is retried without the sweep.
      if (r.changed > 0)
        try {
          await step.run(`refund-overcharge-alert-${store.id}`, () =>
            alertRefundOvercharge(
              { id: store.id, name: store.name, slug: store.slug ?? undefined },
              r.shown,
              r.changed
            )
          );
        } catch (err) {
          logger.error({ err, storeId: store.id }, 'refund-overcharge alert failed');
        }
      if (r.held.length > 0)
        try {
          await step.run(`refund-held-alert-${store.id}`, () =>
            alertHeldRefunds(
              { id: store.id, name: store.name, slug: store.slug ?? undefined },
              r.held
            )
          );
        } catch (err) {
          logger.error({ err, storeId: store.id }, 'refund-held alert failed');
        }
      overOpen += r.found;
      overNew += r.changed;
      if (r.incomplete) incompleteStores.push(store.id);
      if (r.capped) overCapped += 1; // resumes after its saved cursor tomorrow: counted, not an alert
    }
    if (incompleteStores.length > 0)
      await step.run('refund-overcharge-incomplete-alert', () =>
        alertRefundSweepIncomplete(incompleteStores).catch(err =>
          logger.warn({ err }, 'refund-overcharge incomplete alert failed')
        )
      );

    logger.info(
      {
        stores: stores.length,
        drifts,
        refundOverchargeOpen: overOpen,
        refundOverchargeNew: overNew,
        refundOverchargeIncompleteStores: incompleteStores.length,
        refundOverchargeCappedStores: overCapped,
      },
      'accounting-daily-close completed'
    );
    return { stores: stores.length, drifts };
  }
);
