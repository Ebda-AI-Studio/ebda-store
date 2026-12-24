import type { JobDef } from '../../jobs/types';
import logger from '../../logger';
import { inngest } from '../client';
import { sendAlert } from '../../../services/alerts.service';
import { storeNameOf, sweepStoresDb, withStoreDb } from '../../jobs/store-db';
import { stepRunUnlessEmpty } from '../empty-exit';
import { alarmStoreId } from '../../jobs/store-scope';
import { storeMoney } from '../../repo-factory';
import {
  COD_RECEIPT_REPAIR_MAX_AGE_DAYS,
  codReceiptRepairWindowStart,
} from '../../order-receipt-state';
import { logSweepRun } from '../sweep-run-log';
import { loyaltyReversalMissingBody } from '../../accounting/books-alert-texts';
import { codReceiptStaleCountCall, journalStaleCountCall } from '../../jobs/daily-keyed-count';

/**
 * Stuck order-created sweep — scheduled safety net (hourly, Ruling INNGEST-BUDGET-1).
 *
 * The mirror of `payment-webhook-stuck-sweep` for the `order/created` fanout.
 * The `order/created` enqueue (4 call sites: COD create, admin mark-paid single
 * + bulk, and the online-payment webhook) is fire-and-forget: if `inngest.send`
 * fails to enqueue (Inngest outage / misconfig / Railway↔Inngest blip) the four
 * downstream functions — customer email, admin push, WhatsApp notify, CAPI, and
 * the accounting journal — NEVER run for that order, with no `function.failed`
 * to dead-letter (the consumer never started) and no provider retry. A PAID
 * order silently ends up with no confirmation email and, worse, no books entry.
 *
 * This sweep finds orders that are genuinely PAID (`paymentStatus = 'paid'`) but
 * whose fanout never claimed them (`orderCreatedNotifiedAt IS NULL`) past the
 * staleness window, and re-sends `order/created` once per tick. Keyed on
 * `paymentStatus='paid'` specifically so it can NEVER re-notify a still-unpaid
 * online order (the ghost-notification trap the create path guards against) —
 * an unpaid/pending order legitimately has no fanout yet and is excluded.
 *
 * Idempotency-safe: the fanout's first step atomically CLAIMs
 * `order_created_notified_at` (`order-created.ts`), so a re-sent event for an
 * order whose fanout is merely slow/in-flight matches 0 rows on the claim and
 * skips — no double email/push. COD orders (which are `unpaid` until delivery)
 * are intentionally out of scope of the re-send; a COD order's later
 * payment (paid on delivery, paid by courier statement) is covered by the
 * journal reconcile below.
 *
 * Journal reconcile (Ruling JOURNAL-RECONCILE-1): every paid path enqueues the
 * same `order/created` for the books (card webhook, Mark paid, COD paid on
 * delivery, COD paid by statement), and each enqueue only LOGS a failure. The
 * re-send above cannot see a COD order (notified at creation, paid days later),
 * so a lost enqueue there was a paid order with no journal entry, forever. On a
 * Durable Object store's tick this posts the missing sale entry of every order
 * PAID 10 min .. JOURNAL_REPAIR_MAX_AGE_HOURS ago that has none (idempotent on
 * the entry's source id), reports each repair (info) and each failure (P1).
 * Past the window it only DETECTS: once a UTC day it counts paid orders older
 * than the window with no entry and pages P1 `journal.reconcile.stale`.
 */
interface StuckOrder {
  id: string;
  storeId: string;
  locale: string | null;
  createdAt: Date | string; // ISO string once replayed from step memo
}

const STUCK_ORDER_NOTIFY_MINUTES = Number(process.env.STUCK_ORDER_NOTIFY_MINUTES) || 10;
// RECENCY FLOOR (P0 fix, 2026-07-09): the sweep must ONLY recover recently-stuck
// orders, never the historical back-catalog. Without a lower bound, the first
// run swept EVERY paid order whose `orderCreatedNotifiedAt` was NULL — which
// includes all orders predating the claim mechanism — and re-fired order/created
// (confirmation email + admin push + WhatsApp + CAPI + accounting journal) for
// the entire order history across every store. A genuinely-stuck order is caught
// within minutes; 12h is a generous ceiling that safely excludes old orders.
const STUCK_ORDER_MAX_AGE_MINUTES = Number(process.env.STUCK_ORDER_MAX_AGE_MINUTES) || 720;
const SWEEP_TAKE = 200;
const OWNER_MAIL_MAX_AGE_HOURS = 6;
// The journal reconcile looks back further than the re-send: a missing books entry is silent for the shopper, so an
// outage over a weekend must still be repaired. Bounded so a store that turns accounting on never back-posts its history.
const JOURNAL_REPAIR_MAX_AGE_HOURS = Number(process.env.JOURNAL_REPAIR_MAX_AGE_HOURS) || 72;
// A stale count whose countedAt is older than this came from an earlier tick today (a keyed replay): already reported.
const STALE_COUNT_FRESH_MS = 10 * 60_000;

/** Minimal shape of the Inngest `step` this handler uses (kept for unit tests). */
interface SweepStep {
  run<T>(id: string, fn: () => Promise<T>): Promise<T>;
}

/**
 * Extracted handler (testable in isolation — mirrors the other extracted
 * Inngest handlers). The `createFunction` wrapper below just forwards `step`.
 */
export async function handleOrderCreatedStuckSweep(
  step: SweepStep,
  event?: { data?: unknown }
): Promise<{
  swept: number;
  resent: number;
  alerted: number;
  journalsRepaired: number;
  codReceiptsRepaired: number;
}> {
  const journalsRepaired = await repairMissingJournals(step, event);
  const codReceiptsRepaired = await repairMissingCodReceipts(step, event);
  // After the step's own retries: a mail to the owner must not keep the paid orders below from their re-send.
  await restartOwnerMails(step, event).catch((err: unknown) =>
    logger.error({ err }, '[order-created-stuck-sweep] owner mails not checked this time')
  );
  const cutoff = new Date(Date.now() - STUCK_ORDER_NOTIFY_MINUTES * 60_000);
  const floorCutoff = new Date(Date.now() - STUCK_ORDER_MAX_AGE_MINUTES * 60_000);

  // Cross-tenant read — Inngest crons run outside tenant-context middleware.
  const stuck: StuckOrder[] = await stepRunUnlessEmpty(step, 'find-stuck', async () =>
    // PORTED (Ruling CF-JOBS-4): the cron lists the Postgres stores, a DO store's alarm reads its own Durable Object.
    sweepStoresDb(event, {
      fetch: (storeId, db) =>
        db.order.findMany({
          where: {
            storeId,
            paymentStatus: 'paid',
            orderCreatedNotifiedAt: null,
            status: { not: 'cancelled' },
            // Window: older than the notify grace period, but NOT older than the
            // recency floor — so the historical back-catalog is never re-notified.
            createdAt: { lt: cutoff, gt: floorCutoff },
          },
          select: { id: true, storeId: true, locale: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
          take: SWEEP_TAKE,
        }),
      orderKey: r => r.createdAt,
      take: SWEEP_TAKE,
    })
  );

  if (stuck.length === 0)
    return { swept: 0, resent: 0, alerted: 0, journalsRepaired, codReceiptsRepaired };

  let resent = 0;
  await step.run('resend-order-created', async () => {
    for (const o of stuck) {
      try {
        await inngest.send({
          name: 'order/created',
          data: {
            orderId: o.id,
            storeId: o.storeId,
            // Recovery re-send: these are all paid (online) orders. The fanout
            // only uses paymentMethod for the admin-push display string.
            paymentMethod: 'online',
            locale: o.locale ?? undefined,
          },
        });
        resent += 1;
      } catch (err) {
        logger.error({ err, orderId: o.id }, '[order-created-stuck-sweep] re-send failed');
      }
    }
  });
  logger.warn(
    { count: stuck.length, resent },
    '[order-created-stuck-sweep] re-sent order/created for paid-but-unnotified orders'
  );

  // Orders still unnotified past 3× the window mean the re-send itself isn't
  // landing (persistent Inngest delivery problem) — page an operator.
  const veryStaleCutoff = Date.now() - 3 * STUCK_ORDER_NOTIFY_MINUTES * 60_000;
  // new Date(): `stuck` is a memoized step.run result, so createdAt is an ISO
  // string on replay, not a Date (issue 2284's class).
  const veryStale = stuck.filter(o => new Date(o.createdAt).getTime() < veryStaleCutoff);
  if (veryStale.length > 0) {
    await step.run('alert-very-stale', async () => {
      await sendAlert({
        level: 'p1',
        scope: 'platform',
        source: 'order.created.stuck',
        title: `order/created fanout stuck for ${veryStale.length} paid order(s)`,
        body:
          `${veryStale.length} PAID order(s) still have no order/created fanout after ` +
          `> ${3 * STUCK_ORDER_NOTIFY_MINUTES}m — no confirmation email, admin push, ` +
          `WhatsApp notify, CAPI, or accounting journal entry. Re-send isn't landing; ` +
          `check the Cloudflare job dispatch (Worker logs, JOBS_WORKFLOW / JOBS_QUEUE).`,
        context: {
          ids: veryStale.slice(0, 20).map(o => o.id),
          oldestCreatedAt: veryStale[0]
            ? new Date(veryStale[0].createdAt).toISOString()
            : undefined,
        },
      }).catch(() => undefined);
    });
    logger.error(
      { count: veryStale.length },
      '[order-created-stuck-sweep] very-stale paid orders — P1 alerted'
    );
  }

  return {
    swept: stuck.length,
    resent,
    alerted: veryStale.length,
    journalsRepaired,
    codReceiptsRepaired,
  };
}

/**
 * The owner's new-order mail for a cash or InstaPay order whose start event was lost (the re-send below sees paid orders only, and
 * these are paid later). No state is needed: the order id is the run id, so an order that already had its run starts nothing.
 * Six hours back is enough for an hourly tick. An order from before the owner switched the mail on (so every order from before
 * this job existed) starts a run that sends nothing: `emailMeNewOrdersSince` in lib/owner-new-order-mail.ts. A store with the
 * mail switched off starts nothing.
 */
async function restartOwnerMails(
  step: SweepStep,
  event: { data?: unknown } | undefined
): Promise<void> {
  const storeId = alarmStoreId(event);
  if (!storeId) return;
  await step.run('restart-owner-mails', async () => {
    const now = Date.now();
    const placed = await withStoreDb(storeId, async db => {
      const store = await db.store.findUnique({
        where: { id: storeId },
        select: { settings: true },
      });
      const settings = store?.settings as { emailMeNewOrders?: unknown } | null | undefined;
      if (settings?.emailMeNewOrders !== true) return [];
      return db.payment.findMany({
        where: {
          order: { storeId },
          provider: { in: ['cod', 'instapay'] },
          createdAt: {
            lt: new Date(now - STUCK_ORDER_NOTIFY_MINUTES * 60_000),
            gt: new Date(now - OWNER_MAIL_MAX_AGE_HOURS * 3_600_000),
          },
        },
        select: { orderId: true },
        orderBy: { createdAt: 'desc' },
        take: SWEEP_TAKE,
      });
    });
    for (const { orderId } of placed)
      await inngest
        .send({ name: 'order/placed', data: { orderId, storeId } })
        .catch((err: unknown) =>
          logger.error({ err, orderId }, '[order-created-stuck-sweep] owner mail restart failed')
        );
    return placed.length;
  });
}

type StoreMoney = NonNullable<Awaited<ReturnType<typeof storeMoney>>>;
type BooksTrimmed = NonNullable<
  Awaited<ReturnType<StoreMoney['journalRepairSales']>>['booksTrimmed']
>;

/**
 * A store that posts its own books entries (switch on) follows the plan like the queued jobs do: without `accounting.basic` its alarm
 * posts nothing. The sale repair of this job is not part of that: it goes on for every store with accounting on (`setBooksPlan`).
 * Asked only for a switched-on store. A failed lookup changes nothing and is asked again next hour.
 */
async function tellBooksPlan(storeId: string, money: StoreMoney, planOff: boolean): Promise<void> {
  try {
    const { featureService } = await import('../../../services/feature.service.js');
    const allowed = await featureService.isFeatureEnabled(storeId, 'accounting.basic');
    if (allowed === planOff) await money.booksPlan({ allowed });
  } catch (err) {
    logger.warn({ err, storeId }, '[order-created-stuck-sweep] books plan not checked');
  }
}

/**
 * Ruling JOURNAL-RECONCILE-1: post the missing sale entry of each recently paid order on a Durable Object store's tick.
 * Only an alarm run of one store does work (the books live in that store's DO); the platform cron tick opens no step, so
 * an empty tick still costs one execution (Ruling INNGEST-BUDGET-1). Returns how many orders were repaired.
 */
async function repairMissingJournals(
  step: SweepStep,
  event: { data?: unknown } | undefined
): Promise<number> {
  const storeId = alarmStoreId(event);
  if (!storeId) return 0;
  const r = await step.run('repair-missing-journals', async () => {
    const money = await storeMoney(storeId);
    if (!money)
      return {
        repaired: [],
        failed: [],
        staleMissing: 0,
        refundExcess: 0,
        refundExcessSample: [] as string[],
        refundMissing: 0,
        refundMissingSample: [] as string[],
        storeCreditMissing: 0,
        storeCreditMissingSample: [] as string[],
        refundLoyaltyMissing: 0,
      };
    const now = Date.now();
    const fixed = await money.journalRepairSales({
      paidAfterMs: now - JOURNAL_REPAIR_MAX_AGE_HOURS * 3_600_000,
      paidBeforeMs: now - STUCK_ORDER_NOTIFY_MINUTES * 60_000,
      take: SWEEP_TAKE,
    });
    // Detection past the window: counted once per UTC day (keyed op; a same-day replay returns the stored count with its
    // original countedAt), so the P1 below fires once a day per store, not every hour.
    const jc = journalStaleCountCall(now, JOURNAL_REPAIR_MAX_AGE_HOURS);
    const stale = await money.journalStaleCount(jc.args, jc.key);
    const freshCount = now - stale.countedAt < STALE_COUNT_FRESH_MS;
    if (fixed.booksPlanOff !== undefined) await tellBooksPlan(storeId, money, fixed.booksPlanOff);
    return {
      ...fixed,
      staleMissing: freshCount ? stale.missing : 0,
      refundExcess: freshCount ? (stale.refundExcess?.orders ?? 0) : 0,
      refundExcessSample: freshCount ? (stale.refundExcess?.sample ?? []) : [],
      refundMissing: freshCount ? (stale.refundMissing?.returns ?? 0) : 0,
      refundMissingSample: freshCount ? (stale.refundMissing?.sample ?? []) : [],
      storeCreditMissing: freshCount ? (stale.storeCreditMissing?.refunds ?? 0) : 0,
      storeCreditMissingSample: freshCount ? (stale.storeCreditMissing?.sample ?? []) : [],
      refundLoyaltyMissing: freshCount ? (stale.refundLoyaltyMissing?.orders ?? 0) : 0,
      counterErrors: freshCount ? (stale.counterErrors ?? []) : [],
    };
  });
  const counterErrors = (r as { counterErrors?: string[] }).counterErrors ?? [];
  const booksStuck =
    (r as { booksStuck?: Array<{ orderId: string; attempts: number; code: string }> }).booksStuck ??
    [];
  const booksTrimmed = (r as { booksTrimmed?: BooksTrimmed }).booksTrimmed ?? [];
  if (
    r.repaired.length === 0 &&
    r.failed.length === 0 &&
    counterErrors.length === 0 &&
    !(r as { applyFailed?: unknown[] }).applyFailed?.length &&
    booksStuck.length === 0 &&
    booksTrimmed.length === 0 &&
    r.staleMissing === 0 &&
    r.refundExcess === 0 &&
    r.refundMissing === 0 &&
    r.storeCreditMissing === 0 &&
    r.refundLoyaltyMissing === 0
  )
    return 0;
  await step.run('alert-journal-repairs', async () => {
    const store = { id: storeId, name: await storeNameOf(storeId) };
    if (r.repaired.length > 0) {
      logger.warn(
        { storeId, orders: r.repaired.map(o => o.orderId) },
        '[order-created-stuck-sweep] posted missing sale journals for paid orders'
      );
      await sendAlert({
        level: 'info',
        scope: 'store',
        store,
        source: 'journal.reconcile.repaired',
        title: 'Books repaired: paid orders had no sale entry',
        body:
          `${r.repaired.length} paid order(s) had no sale journal entry ` +
          `${STUCK_ORDER_NOTIFY_MINUTES}+ min after payment (the post-payment fan-out was lost) and ` +
          `were posted now. Find why the enqueue failed (Worker logs: fan-out enqueue failed).`,
        context: { storeId, orders: r.repaired.slice(0, 20).map(o => o.orderNumber) },
      }).catch(() => undefined);
    }
    // Told = delivered: `sendAlert` never throws, it answers 'failed' (or 'throttled' / 'skipped'). Only a delivered alert is
    // confirmed to the store; the others are in the next hourly report again, so a repeat is at most one an hour.
    const sent = { stuckOrderIds: [] as string[], trimmedIds: [] as string[] };
    for (const t of booksTrimmed) {
      const outcome = await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: `books.outbox.${t.kind}`,
        title: `Refund needs review: ${t.kind}`,
        throttleBy: t.orderId,
        body: t.body,
        context: { storeId, orderId: t.orderId, ...(t.context ?? {}) },
      }).catch(() => 'failed' as const);
      if (outcome === 'sent') sent.trimmedIds.push(t.id);
    }
    if (booksStuck.length > 0) {
      logger.error(
        { storeId, booksStuck },
        '[order-created-stuck-sweep] the store could not post the books entry of a payment or refund'
      );
      const outcome = await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'books.outbox.stuck',
        title: 'Books: an entry could not be posted after 3 tries',
        body:
          `${booksStuck.length} order(s): the money is recorded, the books entry is not. The store keeps trying by ` +
          `itself; the reason code of each order is below. Reported once a day per order.`,
        context: { storeId, orders: booksStuck },
      }).catch(() => 'failed' as const);
      if (outcome === 'sent') sent.stuckOrderIds = booksStuck.map(o => o.orderId);
    }
    if (sent.stuckOrderIds.length + sent.trimmedIds.length > 0)
      // a lost confirmation repeats the alert next hour; it must not fail the step, which would send every alert here again
      await storeMoney(storeId)
        .then(money => money?.booksAlertsSent(sent))
        .catch((err: unknown) =>
          logger.warn({ err, storeId }, '[order-created-stuck-sweep] books alerts not confirmed')
        );
    if (r.staleMissing > 0) {
      logger.error(
        { storeId, count: r.staleMissing },
        '[order-created-stuck-sweep] paid orders older than the repair window have no sale journal'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.stale',
        title: 'Books: paid orders older than the repair window have no sale entry',
        body:
          `${r.staleMissing} paid order(s) paid more than ${JOURNAL_REPAIR_MAX_AGE_HOURS} h ago have no sale journal ` +
          `entry. The hourly repair only reaches ${JOURNAL_REPAIR_MAX_AGE_HOURS} h back, so these stay missing until ` +
          `booked by hand (or the window is widened for one run). Reported once a day.`,
        context: { storeId, count: r.staleMissing },
      }).catch(() => undefined);
    }
    if (r.refundExcess > 0) {
      logger.error(
        { storeId, count: r.refundExcess },
        '[order-created-stuck-sweep] refund journals moved more than the refund records'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.refund_excess',
        title: 'Books: refund journals reversed more than the refunds recorded',
        body:
          `${r.refundExcess} order(s) have refund journal entries that reverse more than their recorded refunds ` +
          `(a partial refund booked as a whole-sale reversal). Post a correcting entry for each; ledger rows are never edited. Reported once a day.`,
        context: { storeId, count: r.refundExcess, orders: r.refundExcessSample },
      }).catch(() => undefined);
    }
    if (r.refundMissing > 0) {
      logger.error(
        { storeId, count: r.refundMissing },
        '[order-created-stuck-sweep] completed refund returns have no refund journal entry'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.refund_missing',
        title: 'Books: refunds were paid but never booked',
        body:
          `${r.refundMissing} completed refund return(s) have no refund journal entry, so the ` +
          `books still show the sale as kept. Run the refund-journal repair for this store (POST /admin/accounting/refund-journal-repair, ` +
          `a dry run first; it books each return once); ledger rows are never edited. Reported once a day.`,
        context: { storeId, count: r.refundMissing, returns: r.refundMissingSample },
      }).catch(() => undefined);
    }
    if (r.storeCreditMissing > 0) {
      logger.error(
        { storeId, count: r.storeCreditMissing },
        '[order-created-stuck-sweep] store credit refunds have no refund journal entry'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.store_credit_missing',
        title: 'Books: store credit was given but never booked',
        body:
          `${r.storeCreditMissing} refund(s) paid as store credit have no refund journal entry, so the books do not show ` +
          `what the store owes the customer. Run the refund-journal repair for this store (POST ` +
          `/admin/accounting/refund-journal-repair, a dry run first): it books the store-credit returns. Store credit ` +
          `given without a return is not booked by it: a person should check each one still listed. Reported once a day.`,
        context: { storeId, count: r.storeCreditMissing, refunds: r.storeCreditMissingSample },
      }).catch(() => undefined);
    }
    if (r.refundLoyaltyMissing > 0) {
      logger.error(
        { storeId, count: r.refundLoyaltyMissing },
        '[order-created-stuck-sweep] refunded orders kept the loyalty points they earned'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.refund_loyalty_missing',
        title: 'Loyalty: refunded orders kept the points they earned',
        body: loyaltyReversalMissingBody(r.refundLoyaltyMissing),
        context: { storeId, count: r.refundLoyaltyMissing },
      }).catch(() => undefined);
    }
    if (counterErrors.length > 0) {
      logger.error(
        { storeId, counterErrors },
        '[order-created-stuck-sweep] a daily books counter failed'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.counter_failed',
        title: 'Books: a daily check could not run',
        body:
          `The daily books check could not count: ${counterErrors.join(', ')}. The other checks ran. ` +
          `Zero here does not mean clean for these. Reported once a day.`,
        context: { storeId, counterErrors },
      }).catch(() => undefined);
    }
    const applyFailed = (
      r as { applyFailed?: Array<{ orderId: string; orderNumber: string; error: string }> }
    ).applyFailed;
    if (applyFailed && applyFailed.length > 0) {
      logger.error(
        { storeId, orders: applyFailed.map(o => o.orderId) },
        '[order-created-stuck-sweep] sale journals posted but the courier receipt could not be applied'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.cod_apply_failed',
        title: 'Books: a courier receipt could not be applied to its delivered order',
        body:
          `${applyFailed.length} order(s) had their sale posted by the repair, but the cash the courier collected ` +
          `(first error: ${applyFailed[0]?.error ?? 'unknown'}) is still parked on the courier clearing account (2170) ` +
          `and not on COD cash (1020). The sale is correct; the nightly parked-courier-receipts job tries again. ` +
          `This alert is sent once per order.`,
        context: { storeId, orders: applyFailed.slice(0, 20).map(o => o.orderNumber) },
      }).catch(() => undefined);
    }
    if (r.failed.length > 0) {
      logger.error(
        { storeId, failed: r.failed },
        '[order-created-stuck-sweep] could not post missing sale journals'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'journal.reconcile.failed',
        title: 'Books: paid orders have no sale entry and could not be posted',
        body:
          `${r.failed.length} paid order(s) have no sale journal entry and posting ` +
          `it failed (first error: ${r.failed[0]?.error ?? 'unknown'}). The ledger is short by these sales ` +
          `until fixed; the next hourly tick retries.`,
        context: { storeId, orders: r.failed.slice(0, 20).map(o => o.orderNumber) },
      }).catch(() => undefined);
    }
  });
  return r.repaired.length;
}

/**
 * COD-RECEIPT-ATOMIC-1: complete the receipt of every COD order whose cash is recorded but that holds no sale document (a
 * receipt that failed after the cash was collected, e.g. in a bulk mark-paid). A Durable Object store's tick only: the receipt
 * and its gapless serial live in that store's DO. Idempotent per order (an issued order is never selected again), each order in
 * its own savepoint. A repair is reported (info); an order that still cannot be issued pages (P1) and is retried next tick.
 */
async function repairMissingCodReceipts(
  step: SweepStep,
  event: { data?: unknown } | undefined
): Promise<number> {
  const storeId = alarmStoreId(event);
  if (!storeId) return 0;
  const r = await step.run('repair-missing-cod-receipts', async () => {
    const money = await storeMoney(storeId);
    if (!money) return { repaired: [], failed: [], staleMissing: 0 };
    const now = Date.now();
    const windowStart = codReceiptRepairWindowStart(now);
    const fixed = await money.codReceiptRepair({ paidAfterMs: windowStart, take: SWEEP_TAKE });
    // A receipt that keeps failing must not go silent when it ages out of the repair window: count them once a UTC day
    // (keyed op: a same-day replay returns the stored count with its original countedAt) and page. Only orders paid since
    // receipts could be pending at all (one year) count. The window is measured from the START of the UTC day, never from
    // `now`: the key is per day, and arguments that move every hour made the second tick a refused key reuse (prod alert
    // 2026-12-02). An order paid in the last hours of the window is counted by the next day's tick.
    const cc = codReceiptStaleCountCall(now, COD_RECEIPT_REPAIR_MAX_AGE_DAYS);
    const stale = await money.codReceiptStaleCount(cc.args, cc.key);
    return {
      ...fixed,
      staleMissing: now - stale.countedAt < STALE_COUNT_FRESH_MS ? stale.missing : 0,
    };
  });
  if (r.repaired.length === 0 && r.failed.length === 0 && r.staleMissing === 0) return 0;
  await step.run('alert-cod-receipt-repairs', async () => {
    const store = { id: storeId, name: await storeNameOf(storeId) };
    if (r.repaired.length > 0)
      await sendAlert({
        level: 'info',
        scope: 'store',
        store,
        source: 'cod.receipt.repaired',
        title: 'Receipts completed for collected cash-on-delivery orders',
        body: `${r.repaired.length} collected COD order(s) had no receipt number and were issued one now.`,
        context: { storeId, orders: r.repaired.slice(0, 20).map(o => o.orderNumber) },
      }).catch(() => undefined);
    if (r.staleMissing > 0)
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'cod.receipt.stale',
        title:
          'Collected cash-on-delivery orders older than the repair window have no receipt number',
        body:
          `${r.staleMissing} COD order(s) collected more than ${COD_RECEIPT_REPAIR_MAX_AGE_DAYS} days ago still have no ` +
          `receipt number. The hourly repair only reaches ${COD_RECEIPT_REPAIR_MAX_AGE_DAYS} days back, so they stay ` +
          `missing until issued by hand or the window is widened for one run. Reported once a day.`,
        context: { storeId, count: r.staleMissing },
      }).catch(() => undefined);
    if (r.failed.length > 0) {
      logger.error(
        { storeId, failed: r.failed },
        '[order-created-stuck-sweep] COD receipts pending'
      );
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store,
        source: 'cod.receipt.pending',
        title: 'Collected cash-on-delivery orders have no receipt number',
        body:
          `${r.failed.length} COD order(s) are recorded as paid but still have no receipt number and issuing it ` +
          `failed (first error: ${r.failed[0]?.error ?? 'unknown'}). The next hourly tick retries.`,
        context: { storeId, orders: r.failed.slice(0, 20).map(o => o.orderNumber) },
      }).catch(() => undefined);
    }
  });
  return r.repaired.length;
}

export const orderCreatedStuckSweep: JobDef = inngest.createFunction(
  {
    id: 'order-created-stuck-sweep',
    name: 'Order created — sweep paid-but-unnotified orders',
    retries: 1,
    // CADENCE NOTE (2026-08-09) — this is a COST control, not a preference.
    //
    // Neon suspends a compute after 5 minutes idle. Anything polling the database
    // every 5 minutes therefore resets the idle timer just before it fires, and the
    // compute NEVER sleeps. Measured: a previous project ran 195 active hours out of 195 and
    // burned 193 CU-h/month — 76% of the whole account allowance — while the menu
    // projects, which idle normally, used 7-17.
    //
    // order-created-stuck-sweep is threshold-driven: it looks for rows stale by
    // STUCK_ORDER_NOTIFY_MINUTES (10) minutes, so polling every 5 was oversampling it. At */15 the worst-case
    // detection window moves from 10-15 to 10-25 minutes, and the database gets a
    // ~10 minute sleep gap every cycle.
    //
    // Do NOT tighten this back to */5 without re-checking the Neon bill: the whole
    // saving comes from leaving a gap LONGER than the 300s suspend timeout.
    // HOURLY (Ruling INNGEST-BUDGET-1): Inngest Hobby caps executions at 50k/month and Ebda is pre-launch;
    // worst-case detection of a lost order/created enqueue is now 10-70 min, not 10-25.
    // Revisit at launch, when real orders exist (docs/RULINGS.md, docs/ENVIRONMENT.md).
    triggers: [{ cron: '7 * * * *' }], // hourly, off the :00 pile-up
  },
  async ({ step, event }) =>
    logSweepRun('order-created-stuck-sweep', await handleOrderCreatedStuckSweep(step, event))
);
