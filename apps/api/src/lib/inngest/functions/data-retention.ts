import { InstapayReceiptService } from '../../../services/payment-providers/instapay-receipt.service';
import { CUSTOMER_ACCOUNTS_NOT_MOVED, customerAuthRoute } from '../../customer-auth';
import { doStoreIdList } from '../../store-backend';
import type { JobDef } from '../../jobs/types';
import { prisma, withStore, acrossStores, acrossStoresFlat } from '@ebda/database';
import { acrossOpts, alarmStoreId } from '../../jobs/store-scope';
import { storeMoney, storeRepo } from '../../repo-factory';
import { AuthService, eraseNeedsCrmReview } from '../../../services/auth.service';
import { postgresRemovedOnThisWorker } from '../../postgres-present';
import { eraseWholeBacklog } from '../../erasure-backlog';
import logger from '../../logger';
import { shippingAddressNotAnonymized } from './order-anonymize-where';
import { inngest } from '../client';
import {
  PENDING_ERASURE_PAGE,
  sweepPendingErasures,
} from '../../../services/pending-erasure-sweep';
import { sendAlert } from '../../../services/alerts.service';
import { rollUpAiCallMeter } from '../../../services/ai-call-meter-rollup';
import { countPushShoppersAcrossStores } from '../../../services/push-shopper-count';
import { auditLog } from '../../../middleware/security';
import { purgeReplaceBackupsAcrossStores } from '../../../services/catalogue-replace-backup.service';
import {
  purgeSearchLogAcrossStores,
  SEARCH_LOG_RETENTION_DAYS,
} from '../../../services/search-log.service';

/**
 * Data retention crons (iceberg item #15 / applicable GCC data-protection
 * law's "no longer than business need" principle + GDPR Art. 5(1)(e)
 * storage limitation — see docs/privacy/data-map.md).
 *
 * Two passes:
 *
 *   1. abandoned-cart-purge — weekly. Drops AbandonedCart rows older
 *      than 30 days whose customerId is NULL (no logged-in customer
 *      attached). The cart's purpose is the 3-step recovery email
 *      sequence; after a month there's no business value left and
 *      the PII snapshot (customerEmail/customerPhone) needs to go.
 *
 *   2. soft-deleted-user-anonymize — monthly. For any customer User
 *      whose `deletedAt` is older than 12 months and whose row hasn't
 *      been anonymized yet, run the full eraseAccount transaction.
 *      Reuses the session-2b eraseAccount logic so a regulator audit
 *      gets the same anonymization shape regardless of whether the
 *      user clicked "delete account" or the cron caught up to them.
 *
 * Companion policy artifact: docs/RETENTION.md.
 */

const ABANDONED_CART_RETENTION_DAYS = 30;
const SOFT_DELETED_USER_RETENTION_DAYS = 365;
// Egypt MOF tax record retention is 5 years from invoice issue.
// After that the order row is no longer required for tax compliance
// and its PII snapshots (already nullified at customer-erase time,
// but not for orders whose customer never asked to be erased) need
// to be scrubbed under applicable GCC data-protection law's storage
// limitation principle (see docs/privacy/data-map.md).
const ORDER_ANONYMIZE_RETENTION_DAYS = 365 * 5; // 1825 days

// Caps per run so a one-time historical backlog doesn't open
// thousands of Prisma transactions in a single tick.
const ABANDONED_CART_BATCH_CAP = 10_000;
const USER_ANONYMIZE_BATCH_CAP = 200;
const ORDER_ANONYMIZE_BATCH_CAP = 500;

const SOFT_DELETED_CONTINUE_EVENT = 'retention/soft-deleted.continue';
/** The last account tried. Not named `storeId`: a job event with that field is read as a run about one store. */
interface AccountCursor {
  store: string;
  user: string;
}

/** Remember that an account failed, so the next month offers its place to the others first. Never throws. */
async function noteFailedErasure(storeId: string, userId: string): Promise<void> {
  try {
    const route = await customerAuthRoute(storeId, { write: true });
    if (route.kind === 'do') await route.client.call('noteErasureRetry', { userId, ok: false });
  } catch (err) {
    logger.warn({ err, storeId, userId }, 'soft-deleted-user-anonymize: failure not written down');
  }
}

/** Accounts past the limit on the whole platform, as a number; null when any store could not be counted. Never throws. */
async function countExpiredAccounts(before: number): Promise<number | null> {
  try {
    let total = 0;
    for (const storeId of await doStoreIdList()) {
      const route = await customerAuthRoute(storeId, { write: false }).catch(err => {
        if ((err as { code?: unknown }).code === CUSTOMER_ACCOUNTS_NOT_MOVED) return null;
        throw err;
      });
      if (route?.kind === 'do')
        total += await route.client.call<number>('expiredDeletedCount', { before });
    }
    return total;
  } catch (err) {
    logger.error({ err }, 'soft-deleted-user-anonymize: waiting accounts could not be counted');
    return null;
  }
}

export const abandonedCartPurge: JobDef = inngest.createFunction(
  {
    id: 'abandoned-cart-purge-weekly',
    name: 'Purge anonymous abandoned carts older than 30 days',
    retries: 1,
    triggers: [{ cron: '0 4 * * 0' }],
  },
  async ({ event, step }) => {
    const cutoff = new Date(Date.now() - ABANDONED_CART_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    // FORCE RLS: data-retention is cross-tenant — no storeId available.
    // Use withRlsBypass for all DB operations in this cron.
    // Store-scoped table: counted and purged store by store, each in its own scope.
    const candidateCount = await step.run('count-candidates', async () =>
      (
        await acrossStores(
          // PORTED (Ruling CF-R4-5): the store's own rows, on Postgres or on its Durable Object
          async storeId =>
            (await storeRepo(storeId)).db.abandonedCart.count({
              where: { storeId, createdAt: { lt: cutoff }, customerId: null },
            }),
          acrossOpts(event)
        )
      ).reduce((n, r) => n + r.value, 0)
    );

    if (candidateCount === 0) {
      logger.info({ cutoff }, 'abandoned-cart-purge: nothing to purge');
      return { purged: 0 };
    }

    const deleted = await step.run('delete-batch', async () => {
      let removed = 0;
      for (const { value } of await acrossStores(async storeId => {
        const repo = await storeRepo(storeId);
        const candidates = await repo.db.abandonedCart.findMany({
          where: { storeId, createdAt: { lt: cutoff }, customerId: null },
          select: { id: true },
          orderBy: { createdAt: 'asc' },
          take: ABANDONED_CART_BATCH_CAP,
        });
        if (candidates.length === 0) return 0;
        const result = await repo.writer.abandonedCart.deleteMany({
          where: { id: { in: candidates.map(c => c.id) }, storeId },
        });
        return result.count;
      }, acrossOpts(event))) {
        removed += value;
      }
      return removed;
    });

    logger.info({ cutoff, candidateCount, deleted }, 'abandoned-cart-purge: completed');
    return { purged: deleted, remaining: candidateCount - deleted };
  }
);

/**
 * search-log-purge — daily. Drops `search_query_daily` rows older than 90 Cairo days
 * (search program P0, Task 5; Ruling SEARCH-4). The rows hold no identity, but storage
 * limitation still applies: the merchant's insights page reads at most 90 days. Each store
 * is purged in its own tenant transaction (`acrossStores`, strict RLS), soft-deleted stores
 * included. Daily, so the table never holds more than ~91 days per store; one small DELETE
 * per store per run.
 */
export const searchLogPurge: JobDef = inngest.createFunction(
  {
    id: 'search-log-purge-daily',
    name: `Purge storefront search log rows and AI replace undo history older than ${SEARCH_LOG_RETENTION_DAYS} days`,
    retries: 1,
    triggers: [{ cron: '30 4 * * *' }],
  },
  async ({ step }) => {
    // Every store, soft-deleted ones included; one failing store never stops the rest.
    const { purged, failedStores, skippedClosed } = await step.run('purge', () =>
      purgeSearchLogAcrossStores()
    );
    logger.info(
      { purged, failedStores, skippedClosed, retentionDays: SEARCH_LOG_RETENTION_DAYS },
      'search-log-purge: completed'
    );
    // The AI replace undo history rides this daily run (Ruling AITOOLS-5, 90 days, batch-bounded per store).
    const replace = await step.run('purge-ai-replace-backups', () =>
      purgeReplaceBackupsAcrossStores()
    );
    logger.info(
      {
        purged: replace.purged,
        failedStores: replace.failedStores,
        skippedClosed: replace.skippedClosed,
      },
      'ai-replace-backups-purge: completed'
    );
    // COST-BOUNDED-1216: finished days of the AI call meter roll up and raw rows past 35 days go (one failing store never stops the rest).
    const meter = await step.run('rollup-ai-call-meter', () => rollUpAiCallMeter());
    logger.info(
      {
        days: meter.days,
        rows: meter.rows,
        deleted: meter.deleted,
        failedStores: meter.failedStores,
      },
      'ai-call-meter-rollup: completed'
    );
    // TEMPORARY (GROUP-A-1222): totals to read before the web push switch is fixed. After the purges, and never fails the run.
    try {
      const push = await step.run('count-push-shoppers', () => countPushShoppersAcrossStores());
      logger.info(
        {
          shopsOn: push.shopsOn,
          shopsWithDevices: push.shopsWithDevices,
          shopperDevices: push.shopperDevices,
          unreadShops: push.unreadShops,
        },
        'push-shopper-count: completed'
      );
    } catch (err) {
      logger.warn({ err: (err as Error)?.name }, 'push-shopper-count: failed');
    }
    // Loud, after every other store was purged: the run fails, so the failure watch sees it.
    if (failedStores > 0 || replace.failedStores > 0 || meter.failedStores > 0) {
      throw new Error(
        `search-log-purge: ${failedStores} search-log, ${replace.failedStores} replace-backup and ${meter.failedStores} ai-call-meter store(s) failed; see the per-store log`
      );
    }
    return { purged, replaceBackupsPurged: replace.purged, meterRolledRows: meter.rows };
  }
);

/**
 * InstaPay receipt retention (M-025): the personal fields are scrubbed 180 days after a final decision; no screenshot is
 * deleted, whatever its status. Daily; per store, in the store's own scope. See docs/RETENTION.md.
 */
export const instapayReceiptRetention: JobDef = inngest.createFunction(
  {
    id: 'instapay-receipt-retention-daily',
    name: 'Scrub InstaPay receipt personal fields on schedule',
    retries: 1,
    triggers: [{ cron: '30 4 * * *' }],
  },
  async ({ event, step }) => {
    // an alarm run names its store (a DO store sweeps its own receipts); the cron sweeps the Postgres stores
    const only = alarmStoreId(event);
    const out = await step.run('sweep', () =>
      InstapayReceiptService.sweepRetention(new Date(), only)
    );
    logger.info(
      { images: out.images, scrubbed: out.scrubbed },
      'instapay-receipt-retention: completed'
    );
    return out;
  }
);

export const softDeletedUserAnonymize: JobDef = inngest.createFunction(
  {
    id: 'soft-deleted-user-anonymize-monthly',
    name: 'Anonymize customer users soft-deleted > 12 months ago',
    retries: 2,
    triggers: [{ cron: '0 2 1 * *' }, { event: SOFT_DELETED_CONTINUE_EVENT }],
  },
  async ({ event, step }) => {
    const cutoff = new Date(Date.now() - SOFT_DELETED_USER_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    // Without `ERASE_WHOLE_BACKLOG` a month TRIES at most one batch, as it always did (a try that fails may already have erased a
    // part, so tries are what is limited): accounts that never failed first, then the failed ones, and the rest is counted.
    // With it, a run that filled its batch queues the next one, behind the last account tried, until nobody is left.
    const whole = eraseWholeBacklog();
    const after: AccountCursor | null = event.data?.after ?? null;
    let failed: number = event.data?.failed ?? 0;
    // a follow-up run that finds the setting switched off erases nobody; it only counts
    const batch = after && !whole ? 0 : USER_ANONYMIZE_BATCH_CAP;

    // Already-erased rows have email `erased-<uuid>@anonymized.local`
    // (see AuthService.eraseAccount). Skip those — re-running the
    // erase transaction is idempotent but wastes a write per row.
    // FORCE RLS: cross-tenant cron — use withRlsBypass throughout.
    // Customers live in their store's scope: found store by store.
    const page = await step.run('find-candidates', async () => {
      let unread: number = event.data?.unreadStores ?? 0;
      let next: AccountCursor | null = null;
      // No Postgres on this Worker (Ruling NZ-D23): there are no Postgres customer rows to find; the DO stores below are the source.
      const pgRows =
        after || postgresRemovedOnThisWorker()
          ? []
          : await acrossStoresFlat(storeId =>
              prisma.user.findMany({
                where: {
                  storeId,
                  role: 'customer',
                  deletedAt: { not: null, lt: cutoff },
                  NOT: { email: { startsWith: 'erased-' } },
                },
                select: { id: true },
                take: USER_ANONYMIZE_BATCH_CAP,
              })
            );
      // The Postgres half has no cursor (no deployed Worker has Postgres): a full batch there counts as a store not read to the end.
      if (pgRows.length >= USER_ANONYMIZE_BATCH_CAP) unread += 1;
      const found: Array<{ id: string; storeId?: string }> = pgRows.slice(
        0,
        USER_ANONYMIZE_BATCH_CAP
      );
      // N-9: customers of stores served by their StoreDO are that DO's; their Postgres rows are stale copies.
      const stores = (await doStoreIdList()).sort().filter(id => !after || id >= after.store);
      const unreadStores = new Set<string>();
      for (const failedBefore of whole ? [undefined] : [false, true]) {
        for (const storeId of stores) {
          const from = after?.store === storeId ? after.user : '';
          const room = batch - found.length;
          if (room <= 0) {
            next ??= { store: storeId, user: from };
            break;
          }
          if (unreadStores.has(storeId)) continue;
          try {
            const route = await customerAuthRoute(storeId, { write: false });
            if (route.kind !== 'do') continue;
            const ids = await route.client.call<string[]>('expiredDeleted', {
              before: cutoff.getTime(),
              limit: room,
              after: from,
              failedBefore,
            });
            for (const id of ids) found.push({ id, storeId });
            if (ids.length >= room) {
              next = { store: storeId, user: ids[ids.length - 1]! };
              break;
            }
          } catch (err) {
            // a store whose accounts were never moved is skipped as before (the route raised its P1)
            if ((err as { code?: unknown }).code === CUSTOMER_ACCOUNTS_NOT_MOVED) continue;
            // one store that does not answer never stops the others; it is counted and reported at the end
            unreadStores.add(storeId);
            logger.error({ err, storeId }, 'soft-deleted-user-anonymize: store could not be read');
          }
        }
        if (next) break;
      }
      // A short hiccup must not cost a store a whole month: ask the silent ones once more, with the places that are left.
      for (const storeId of [...unreadStores]) {
        const room = batch - found.length;
        if (room <= 0) break;
        try {
          const route = await customerAuthRoute(storeId, { write: false });
          // a store can answer once and fail on a later read: what it already gave is not queued twice
          const have = new Set(found.filter(f => f.storeId === storeId).map(f => f.id));
          const limit = room + have.size;
          const ids =
            route.kind === 'do'
              ? await route.client.call<string[]>('expiredDeleted', {
                  before: cutoff.getTime(),
                  limit,
                  after: after?.store === storeId ? after.user : '',
                })
              : [];
          const fresh = ids.filter(id => !have.has(id));
          for (const id of fresh.slice(0, room)) found.push({ id, storeId });
          if (ids.length < limit && fresh.length <= room) unreadStores.delete(storeId);
          else if (!whole) {
            // the limit is reached: the rest of this store is in the count of those who wait
            unreadStores.delete(storeId);
            next = { store: storeId, user: ids[ids.length - 1]! };
          }
        } catch (err) {
          logger.error({ err, storeId }, 'soft-deleted-user-anonymize: store still not readable');
        }
      }
      return { found, next, unread: unread + unreadStores.size };
    });
    const candidates = page.found;

    let anonymized = 0;
    for (const { id, storeId: doStore } of candidates) {
      // Each user gets its own step.run so a single failure doesn't
      // abort the whole batch — Inngest retries the failed step
      // independently per the function-level `retries: 2`.
      try {
        await step.run(`anonymize-${id}`, async () => {
          // Retention erasure spans every store (Ruling W-7); actor is 'system'.
          const outcome = await AuthService.eraseAccount(id, {
            actorId: 'system',
            ...(doStore ? { storeHint: doStore } : {}),
          });
          await auditLog({
            action: 'user.account.anonymized_by_retention_cron',
            userId: id,
            resourceType: 'user',
            resourceId: id,
            // #1880: record whether the merchant-CRM copy was scrubbed.
            details: { ...outcome, crmReviewNeeded: eraseNeedsCrmReview(outcome) },
          });
        });
        anonymized += 1;
      } catch (err) {
        // Keep going — log the failure, leave the row for next month, behind the accounts that never failed.
        failed += 1;
        if (doStore) await noteFailedErasure(doStore, id);
        logger.error(
          { err, userId: id, cutoff },
          'soft-deleted-user-anonymize: row failed, will retry next run'
        );
      }
    }

    const counts = { failed, unreadStores: page.unread };
    if (page.next && !whole) {
      // Everything still past the limit, less the accounts tried just now that failed (reported as failed). null = not countable.
      const total = await countExpiredAccounts(cutoff.getTime());
      const waiting = total === null ? null : Math.max(0, total - failed);
      const done = waiting === 0 && failed === 0 && page.unread === 0;
      const report = { anonymized, ...counts, waiting, done };
      logger.warn(
        { cutoff, ...report },
        'soft-deleted-user-anonymize: monthly limit reached, the rest was counted'
      );
      if (!done) {
        await sendAlert({
          level: failed > 0 || page.unread > 0 ? 'p1' : 'info',
          source: 'cron.soft-deleted-user-anonymize',
          scope: 'platform',
          title: 'Monthly erasure of deleted accounts stopped at its limit',
          body: `${anonymized} account(s) erased. Still waiting past the 12-month limit: ${waiting ?? 'could not be counted'}. ${failed} failed, ${page.unread} store(s) could not be read. ERASE_WHOLE_BACKLOG=true erases all of them in one go and cannot be undone.`,
          context: { ...counts, waiting },
        }).catch(() => undefined);
      }
      return report;
    }
    if (page.next) {
      logger.warn(
        { cutoff, anonymized, ...counts, after: page.next },
        'soft-deleted-user-anonymize: not finished, more accounts remain'
      );
      // The LAST act: a retry repeats an idempotent batch, and a follow-up that cannot be queued fails the run loudly.
      await step.sendEvent('continue', {
        name: SOFT_DELETED_CONTINUE_EVENT,
        data: { after: page.next, ...counts },
      });
      return { anonymized, ...counts, done: false };
    }
    const done = failed === 0 && page.unread === 0;
    if (!done) {
      await sendAlert({
        level: 'p1',
        source: 'cron.soft-deleted-user-anonymize',
        scope: 'platform',
        title: 'Monthly erasure of deleted accounts did not reach everyone',
        body: `${failed} account(s) could not be erased and ${page.unread} store(s) could not be read. Their data is still there. The next run is on the 1st of next month; the Worker log names each one.`,
        context: counts,
      }).catch(() => undefined);
    }
    logger.info(
      { cutoff, candidates: candidates.length, anonymized, ...counts, done },
      done
        ? 'soft-deleted-user-anonymize: completed'
        : 'soft-deleted-user-anonymize: ended with accounts not reached'
    );
    return { anonymized, ...counts, done };
  }
);

/**
 * Order anonymization at 5 years.
 *
 * Egypt MOF requires invoice retention ≥5 years for tax compliance.
 * After that window the order ROW can still survive (financial record)
 * but its PII snapshots must go (applicable GCC data-protection law +
 * GDPR Art. 5(1)(e) storage limitation — see
 * docs/privacy/data-map.md).
 *
 * The eraseAccount path already scrubs orders' shipping/billing JSON
 * to `{ anonymized: true }` and nulls customerId AT CUSTOMER-ERASE TIME.
 * But orders whose customer NEVER asked to be erased (most cases) keep
 * their PII forever without this cron.
 *
 * Candidate: order.createdAt < now - 5y AND shippingAddress NOT already
 * `{anonymized:true}` (idempotent — re-runs skip already-scrubbed rows).
 * No-op until the first orders age into the 5y window (earliest Ebda
 * order is 2026-04-26 → first run with candidates lands ~2031-04-26).
 *
 * Schedule: monthly, 1st of month 03:30 UTC (offset from the user
 * anonymization at 02:00 + audit-log archive at 03:00 to spread Neon I/O).
 */
export const orderAnonymizeAtFiveYears: JobDef = inngest.createFunction(
  {
    id: 'order-anonymize-5y-monthly',
    name: 'Anonymize orders older than 5 years (Egypt MOF retention window)',
    retries: 2,
    triggers: [{ cron: '30 3 1 * *' }],
  },
  async ({ event, step }) => {
    const cutoff = new Date(Date.now() - ORDER_ANONYMIZE_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    // A store on its Durable Object scrubs its own orders on its alarm, in one statement (Ruling CF-JOBS-4B): the marker
    // `{"anonymized":true}` makes a scrubbed order stop matching, so a second delivery finds nothing left.
    const only = alarmStoreId(event);
    if (only && (await storeRepo(only)).backend === 'do') {
      const out = await step.run('anonymize-do', async () => {
        const money = await storeMoney(only);
        if (!money) throw new Error(`order-anonymize-5y: no money client for DO store ${only}`);
        // One batch a month, as always. With `ERASE_WHOLE_BACKLOG`, batch after batch until one changes nothing (a scrubbed order
        // never matches again, so this ends).
        let anonymized = 0;
        for (;;) {
          const batch = await money.orderAnonymize({
            cutoffMs: cutoff.getTime(),
            limit: ORDER_ANONYMIZE_BATCH_CAP,
          });
          anonymized += batch.anonymized;
          if (batch.anonymized === 0 || batch.remaining === 0 || !eraseWholeBacklog())
            return { anonymized, waiting: batch.remaining };
        }
      });
      const done = out.waiting === 0;
      logger[done ? 'info' : 'warn'](
        { cutoff, storeId: only, ...out },
        done
          ? 'order-anonymize-5y: completed (durable object)'
          : 'order-anonymize-5y: monthly limit reached, more old orders wait (durable object)'
      );
      if (!done) {
        await sendAlert({
          level: 'info',
          source: 'cron.order-anonymize-5y',
          scope: 'store',
          store: { id: only, name: only },
          title: 'Monthly scrub of five-year-old orders stopped at its limit',
          body: `${out.anonymized} order(s) scrubbed, ${out.waiting} still wait. ERASE_WHOLE_BACKLOG=true scrubs all of them in one go and cannot be undone.`,
          context: { ...out },
        }).catch(() => undefined);
      }
      return { ...out, failed: 0, done };
    }

    // FORCE RLS: cross-tenant cron — use withRlsBypass throughout.
    const candidates = await step.run('find-candidates', async () =>
      (
        await acrossStoresFlat(
          storeId =>
            prisma.order.findMany({
              where: {
                storeId,
                createdAt: { lt: cutoff },
                ...shippingAddressNotAnonymized,
              },
              select: { id: true, storeId: true, createdAt: true },
              take: ORDER_ANONYMIZE_BATCH_CAP,
              orderBy: { createdAt: 'asc' },
            }),
          acrossOpts(event)
        )
      )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, ORDER_ANONYMIZE_BATCH_CAP)
        .map(o => ({ id: o.id, storeId: o.storeId }))
    );

    if (candidates.length === 0) {
      logger.info({ cutoff }, 'order-anonymize-5y: nothing to anonymize');
      return { anonymized: 0 };
    }

    let anonymized = 0;
    let failed = 0;
    const anonymizedJson = { anonymized: true } as const;

    for (const { id, storeId } of candidates) {
      try {
        await step.run(`anonymize-${id}`, () =>
          withStore(storeId, tx =>
            tx.order.update({
              where: { id, storeId },
              data: {
                customerId: null,
                shippingAddress: anonymizedJson,
                billingAddress: anonymizedJson,
                customerNotes: null,
                buyerKey: null,
                areaKey: null,
              },
            })
          )
        );
        anonymized += 1;
      } catch (err) {
        failed += 1;
        logger.error(
          { err, orderId: id, cutoff },
          'order-anonymize-5y: row failed, will retry next run'
        );
      }
    }

    logger.info(
      { cutoff, candidates: candidates.length, anonymized, failed },
      'order-anonymize-5y: completed'
    );
    return { anonymized, failed };
  }
);

/**
 * Shopper closures that stopped after the store half (the identity step failed twice and the account was locked): retried
 * daily until the sign-in record is erased, with per-user backoff and a P1 from the third failed sweep (PDPL: nothing may wait on
 * a human noticing). The same erasure the closure and the retention cron run; every step is idempotent.
 */
export const pendingErasureSweep: JobDef = inngest.createFunction(
  {
    id: 'pending-erasure-sweep-daily',
    name: 'Finish shopper closures that stopped half-way',
    retries: 1,
    triggers: [{ cron: '30 3 * * *' }],
  },
  async ({ step }) =>
    step.run('sweep', () =>
      sweepPendingErasures({
        storeIds: () => doStoreIdList(),
        list: async storeId => {
          const route = await customerAuthRoute(storeId, { write: false });
          return route.kind === 'do'
            ? route.client.call<Array<{ userId: string; tries: number; status: string }>>(
                'pendingErasures',
                { limit: PENDING_ERASURE_PAGE }
              )
            : [];
        },
        wholeBacklog: eraseWholeBacklog(),
        count: async storeId => {
          const route = await customerAuthRoute(storeId, { write: false });
          return route.kind === 'do' ? route.client.call<number>('pendingErasureCount', {}) : 0;
        },
        lock: (storeId, userId) => AuthService.lockStuckShopper(userId, storeId),
        erase: (storeId, userId) =>
          AuthService.eraseAccount(userId, {
            actorId: 'system',
            storeHint: storeId,
            refuseOpen: true,
          }),
        note: async (storeId, userId, ok) => {
          const route = await customerAuthRoute(storeId, { write: true });
          return route.kind === 'do'
            ? route.client.call<{ tries: number }>('noteErasureRetry', { userId, ok })
            : { tries: 0 };
        },
      })
    )
);
