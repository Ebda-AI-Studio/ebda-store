/**
 * Refund-journal repair: book the refund entry of a completed refund return that has none (manual methods; every method for an order with every unit back).
 *
 * Why: until the LIKE-pattern fix (a460705d6) the refund journal threw inside its transaction on workerd for a uuid order id and
 * the whole entry rolled back, so refunds recorded before the fix have the sale + COGS entries and NO refund entry. The daily
 * reconcile only COUNTS them (`refundMissing`); the sale backfill skips them (it replays only refunds older than the sale entry).
 *
 *  - SELECTION mirrors the reconcile detector (`countRefundJournalMissing`): a completed return/refund with a manual method and
 *    refund amount > 0, of an order that still stands (not cancelled / refunded), whose sale entry is posted, finished over an hour ago, and with no
 *    `<orderId>:partial:<returnId>` entry (or its `:cogs` twin).
 *    One difference from the detector's method filter: an order with EVERY unit back is booked whole by `journalRefund`, which writes an entry for each of its
 *    unbooked returns whatever the method, so for such an order the dry run lists them all (a trial that showed one entry while
 *    the real run wrote two was the BOOKS finding of 2026-12-08). A partly-returned order lists manual returns and store-credit returns.
 *  - ROUTING mirrors accounting-post-refund-journal: every unit of the order back => the whole-order op `journalRefund` (books each
 *    unjournaled return with its own amount, clamped to the sale's headroom); some unit still out => the item-level
 *    `journalPartialReturn` keyed on the return id. Both are idempotent per refund key, so a rerun posts nothing twice.
 *  - GATES mirror the live job and the sale backfill: store accounting setting + plan feature `accounting.basic` (a store failing
 *    either is skipped, counted by reason). A real run needs ONE storeId (400); an unresolved storeId is a 404.
 *  - Returns updated in the last hour are skipped (the detector's grace). An order cancelled / refunded while the
 *    run reads it is reversed whole, gets no per-return entry and is reported as `reversed_whole_order`, not `unresolved`.
 *  - Never aborts on a money fact: the ops clamp and alert themselves. Integer piasters throughout (the ops own the arithmetic).
 *  - DRY-RUN by default: reports the candidates and writes nothing.
 *  - One failing return or store never stops the run: failures are counted (`errors`) and listed with their code. A return still
 *    without an entry after its op ran is counted as `unresolved` (never silently treated as fixed).
 *  - BOUNDED + RESUMABLE: ordered by (store id, return id); `cursor` = the last return handled; `budget` caps returns scanned.
 *  - Tenant scope: only the store-scoped repo and money clients (`storeRepo` / `storeMoney`).
 */
import { d1All } from '../../services/platform/billing-d1';
import { featureService } from '../../services/feature.service';
import { AppError } from '../../middleware/error-handler';
import { sendAlert } from '../../services/alerts.service';
import { lookupStore } from '../definer';
import { decodeCursor } from '../wa/buyer-key-backfill';
import logger from '../logger';
import { storeMoney, storeRepo } from '../repo-factory';

interface RefundRepairStoreReport {
  storeId: string;
  scanned: number;
  /** returns with no refund entry: would be (dry run) / were handled */
  candidates: number;
  /** returns that have their refund entry after this run */
  repaired: number;
  /** returns still without an entry after their op ran (the op declined: surfaced, not hidden) */
  unresolved: number;
  reasons: Record<string, number>;
  /** `<orderId>:partial:<returnId>` of the candidates (capped) */
  keys: string[];
  errors: Array<{ returnId: string; code: string }>;
  storeSkipped:
    | 'gone'
    | 'not_do'
    | 'accounting_off'
    | 'plan_gate'
    | 'setting_unreadable'
    | 'error'
    | null;
  done: boolean;
}
interface RefundRepairResult {
  dryRun: boolean;
  stores: RefundRepairStoreReport[];
  totals: {
    storesVisited: number;
    scanned: number;
    candidates: number;
    repaired: number;
    unresolved: number;
    errors: number;
    byReason: Record<string, number>;
  };
  nextCursor: string | null;
}

interface Cursor {
  s: string;
  o: string | null;
}
const PAGE = 200;
export const REFUND_REPAIR_MAX_BUDGET = 500;
const DEFAULT_BUDGET = 200;
const LIST_CAP = 200;
const encodeCursor = (c: Cursor): string => Buffer.from(JSON.stringify(c)).toString('base64url');
const codeOf = (err: unknown): string =>
  String((err as { code?: unknown })?.code ?? (err as Error)?.name ?? 'unknown').slice(0, 64);
const bump = (r: Record<string, number>, k: string, n = 1): void => {
  r[k] = (r[k] ?? 0) + n;
};

/**
 * The refund methods a staff member books by hand. A LOCAL copy: the Node build (apps/api/dist, what the integration job boots)
 * cannot resolve '@ebda-src/repo' at runtime (only the Workers bundle and vitest can). The workerd test pins it equal to
 * `MANUAL_RETURN_METHODS` in packages/repo/src/do/refundable.ts, so drift fails a test.
 */
export const MANUAL_RETURN_METHODS = ['cash', 'bank_transfer', 'manual'] as const;

/** Same grace as the reconcile detector (`countRefundJournalMissing`): a return finished in the last hour may still be queued. */
const GRACE_MS = 3_600_000;

type Repo = Awaited<ReturnType<typeof storeRepo>>;

/** Is every unit of the order back? Same test as the whole-order refund journal's `stillOut`. */
async function allUnitsBack(repo: Repo, storeId: string, orderId: string): Promise<boolean> {
  const lines = await repo.db.orderItem.findMany({
    where: { orderId },
    select: { id: true, quantity: true },
  });
  const done = await repo.db.return.findMany({
    where: { storeId, orderId, status: 'completed', type: { in: ['return', 'refund'] } },
    select: { items: { select: { orderItemId: true, quantity: true } } },
  });
  const back = new Map<string, number>();
  for (const r of done)
    for (const i of (r.items ?? []) as Array<{ orderItemId: string; quantity: number }>)
      back.set(i.orderItemId, (back.get(i.orderItemId) ?? 0) + Number(i.quantity));
  return lines.every(l => (back.get(l.id as string) ?? 0) >= Number(l.quantity));
}

const hasRefundEntry = async (repo: Repo, storeId: string, orderId: string, returnId: string) => {
  const base = `${orderId}:partial:${returnId}`;
  return !!(await repo.db.journalEntry.findFirst({
    where: { storeId, source: 'order', sourceId: { in: [base, `${base}:cogs`] } },
    select: { id: true },
  }));
};

/** The store's own accounting switch, read from its DO config. `undefined` = unreadable (throw or no config row). */
async function readAccountingSwitch(storeId: string): Promise<boolean | undefined> {
  try {
    const row = await (
      await storeRepo(storeId)
    ).db.store.findUnique({ where: { id: storeId }, select: { accountingEnabled: true } });
    return typeof row?.accountingEnabled === 'boolean' ? row.accountingEnabled : undefined;
  } catch {
    return undefined;
  }
}

async function repairStore(
  storeId: string,
  from: string | null,
  dryRun: boolean,
  budget: number
): Promise<{ report: RefundRepairStoreReport; last: string | null }> {
  const report: RefundRepairStoreReport = {
    storeId,
    scanned: 0,
    candidates: 0,
    repaired: 0,
    unresolved: 0,
    reasons: {},
    keys: [],
    errors: [],
    storeSkipped: null,
    done: false,
  };
  const skipStore = (why: NonNullable<RefundRepairStoreReport['storeSkipped']>) => {
    report.storeSkipped = why;
    report.done = true;
    return { report, last: from };
  };
  try {
    if (!(await lookupStore({ id: storeId }, ['active', 'inactive', 'suspended'])))
      return skipStore('gone');
    // Same gates as the live refund job and the sale backfill: the store's accounting setting, then the plan feature.
    // This tool writes outside the normal flow, so it never guesses: a setting it cannot read (the DO read throws, or the
    // config row is absent) skips the store and alerts. (The shared directory keeps such a store ON; this route does not.)
    const accountingOn = await readAccountingSwitch(storeId);
    if (accountingOn === undefined) {
      logger.error(
        { storeId },
        'refund-journal repair: accounting setting unreadable, store skipped'
      );
      await sendAlert({
        level: 'p1',
        source: 'accounting.refund-journal-repair.setting_unreadable',
        title: 'Refund-journal repair skipped a store: accounting setting unreadable',
        context: { storeId, dryRun },
      }).catch(() => undefined);
      return skipStore('setting_unreadable');
    }
    if (!accountingOn) return skipStore('accounting_off');
    if (!(await featureService.isFeatureEnabled(storeId, 'accounting.basic')))
      return skipStore('plan_gate');
    const repo = await storeRepo(storeId);
    const money = await storeMoney(storeId);
    if (repo.backend !== 'do' || !money) return skipStore('not_do');
    let after = from;
    const wholeDone = new Set<string>();
    // returns the whole-order op booked together with the one that triggered it: already counted (candidate + repaired) there,
    // so their own row, reached later in this run, is not counted a second time and not mistaken for an old entry
    const bookedWithOrder = new Set<string>();
    while (report.scanned < budget) {
      const take = Math.min(PAGE, budget - report.scanned);
      const rows = await repo.db.return.findMany({
        where: {
          storeId,
          status: 'completed',
          type: { in: ['return', 'refund'] },
          refundAmount: { gt: 0 },
          // Every method: an order with every unit back is booked WHOLE by `journalRefund`, which writes an entry for each of
          // its unbooked returns whatever the method. The dry run must list exactly those, so the method is judged per return
          // below (a partly-returned order books only a manual one, like the daily detector).
          updatedAt: { lte: new Date(Date.now() - GRACE_MS) },
          ...(after ? { id: { gt: after } } : {}),
        },
        orderBy: { id: 'asc' },
        take,
        select: {
          id: true,
          orderId: true,
          refundAmount: true,
          refundMethod: true,
          items: { select: { orderItemId: true, quantity: true } },
        },
      });
      for (const r of rows) {
        report.scanned++;
        after = r.id as string;
        const orderId = r.orderId as string;
        try {
          const order = await repo.db.order.findFirst({
            where: { id: orderId, storeId },
            select: { status: true, deletedAt: true },
          });
          if (!order || order.deletedAt) {
            bump(report.reasons, 'order_gone');
            continue;
          }
          if (order.status === 'cancelled' || order.status === 'refunded') {
            bump(report.reasons, 'order_cancelled_or_refunded');
            continue;
          }
          const sale = await repo.db.journalEntry.findFirst({
            // the sale that stands: the sale itself, or its correction when a part refund reversed it whole
            where: {
              storeId,
              source: 'order',
              sourceId: { in: [orderId, `${orderId}:correction`] },
              status: 'posted',
            },
            select: { id: true },
          });
          if (!sale) {
            bump(report.reasons, 'no_posted_sale');
            continue;
          }
          if (bookedWithOrder.has(r.id as string)) continue;
          if (await hasRefundEntry(repo, storeId, orderId, r.id as string)) {
            bump(report.reasons, 'already_journaled');
            continue;
          }
          // ONE routing decision for the dry run and the real run: every unit back => the whole-order op books this return
          // (any method); otherwise a manual return, or one paid as store credit (booked to 2160 by the same partial-return op,
          // register row 3466: a 3,200 store-credit return sat without an entry), has an item-level entry to write.
          const wholeOrder = await allUnitsBack(repo, storeId, orderId);
          if (
            !wholeOrder &&
            !(MANUAL_RETURN_METHODS as readonly string[]).includes(String(r.refundMethod)) &&
            r.refundMethod !== 'store_credit'
          ) {
            bump(report.reasons, 'not_manual_partial_return');
            continue;
          }
          report.candidates++;
          if (report.keys.length < LIST_CAP) report.keys.push(`${orderId}:partial:${r.id}`);
          // Found-money 3321: the trial run reports the SAME route as the real run (the whole-order reversal, once per order,
          // and the amount-only routing), so what it lists is what the real run writes. Only the writes are skipped.
          const items = (r.items ?? []) as Array<{ orderItemId: string; quantity: number }>;
          if (wholeOrder && !wholeDone.has(orderId)) {
            // keys stay the per-return keys (main's test pins that dry and real list the same set; the flag counts them)
            bump(report.reasons, 'whole_order_reversal');
          } else if (!wholeOrder && items.length === 0) {
            bump(report.reasons, 'routed_amount_only');
          }
          if (dryRun) {
            if (wholeOrder) wholeDone.add(orderId);
            continue;
          }
          if (wholeOrder) {
            // the whole-order op books every unjournaled return of the order: once per order per run
            if (!wholeDone.has(orderId)) {
              wholeDone.add(orderId);
              // the op books every unbooked return of the order: list the others NOW, so the real run reports what it writes
              const others = (
                await repo.db.return.findMany({
                  where: {
                    storeId,
                    orderId,
                    status: 'completed',
                    type: { in: ['return', 'refund'] },
                    refundAmount: { gt: 0 },
                    id: { not: r.id as string },
                  },
                  select: { id: true },
                })
              ).map(x => x.id as string);
              const unbooked: string[] = [];
              for (const id of others)
                if (!(await hasRefundEntry(repo, storeId, orderId, id))) unbooked.push(id);
              await money.journalRefund({ orderId });
              for (const id of unbooked) {
                bookedWithOrder.add(id);
                report.candidates++;
                if (report.keys.length < LIST_CAP) report.keys.push(`${orderId}:partial:${id}`);
                if (await hasRefundEntry(repo, storeId, orderId, id)) report.repaired++;
                else {
                  report.unresolved++;
                  bump(report.reasons, 'unresolved_after_repair');
                }
              }
            }
          } else if (items.length === 0) {
            // A return with no lines on a partly-returned order is an amount-only refund: route it through the amount-only op
            // (the same routing as refund-replay.ts), keyed on the return id. Never skipped: the money already left.
            await money.journalAmountOnlyRefund({
              orderId,
              refundKey: r.id as string,
              amount: Number(r.refundAmount ?? 0),
            });
          } else {
            await money.journalPartialReturn({ orderId, refundKey: r.id as string, items });
          }
          if (await hasRefundEntry(repo, storeId, orderId, r.id as string)) {
            report.repaired++;
          } else {
            const saleStillPosted = await repo.db.journalEntry.findFirst({
              where: {
                storeId,
                source: 'order',
                sourceId: { in: [orderId, `${orderId}:correction`] },
                status: 'posted',
              },
              select: { id: true },
            });
            if (!saleStillPosted) {
              // every unit back: the whole-order reversal reversed the sale (+ COGS + partials) and wrote no per-return entry.
              // The ledger changed, so it is neither "repaired" (no entry for this return) nor "unresolved".
              bump(report.reasons, 'reversed_whole_order');
            } else {
              // the op ran and declined (clamped to nothing, ...): record it, never claim it fixed
              report.unresolved++;
              bump(report.reasons, 'unresolved_after_repair');
              logger.error(
                { storeId, orderId, returnId: r.id },
                'refund-journal repair: no entry after the op ran'
              );
            }
          }
        } catch (err) {
          logger.error(
            { storeId, returnId: r.id, code: codeOf(err) },
            'refund-journal repair: return failed'
          );
          report.errors.push({ returnId: r.id as string, code: codeOf(err) });
        }
      }
      if (rows.length < take) {
        report.done = true;
        break;
      }
    }
    return { report, last: after };
  } catch (err) {
    logger.error({ storeId, code: codeOf(err) }, 'refund-journal repair: store failed');
    return skipStore('error');
  }
}

export async function runRefundJournalRepair(opts: {
  dryRun: boolean;
  cursor?: string;
  budget?: number;
  storeId?: string;
}): Promise<RefundRepairResult> {
  // A write never spans stores: a real run names ONE store (a dry run may cover the fleet).
  if (!opts.dryRun && !opts.storeId)
    throw new AppError(400, 'VALIDATION_ERROR', 'storeId is required when dryRun is false');
  const budget = Math.max(1, Math.min(opts.budget ?? DEFAULT_BUDGET, REFUND_REPAIR_MAX_BUDGET));
  const cur = decodeCursor(opts.cursor);
  const stores = await d1All<{ id: string }>(
    `SELECT id FROM stores WHERE deleted_at IS NULL AND storage_backend = 'do' ${opts.storeId ? 'AND id = ?2' : ''} AND id >= ?1 ORDER BY id`,
    cur?.s ?? '',
    ...(opts.storeId ? [opts.storeId] : [])
  );
  // An explicit store that does not resolve (unknown, deleted, not on its DO) is an error, never "nothing to repair".
  if (opts.storeId && stores.length === 0)
    throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found or not on a Durable Object');
  const reports: RefundRepairStoreReport[] = [];
  let left = budget;
  let nextCursor: string | null = null;
  for (const { id } of stores) {
    // a visit costs 1 and a store needs room for at least one return, so an idle fleet cannot run unbounded
    if (left < 2) {
      nextCursor = encodeCursor({ s: id, o: cur?.s === id ? cur.o : null });
      break;
    }
    left -= 1;
    const { report, last } = await repairStore(id, cur?.s === id ? cur.o : null, opts.dryRun, left);
    reports.push(report);
    left -= report.scanned;
    if (!report.done) {
      nextCursor = encodeCursor({ s: id, o: last });
      break;
    }
  }
  const byReason: Record<string, number> = {};
  for (const r of reports) {
    for (const [k, v] of Object.entries(r.reasons)) bump(byReason, k, v);
    if (r.storeSkipped) bump(byReason, `store_${r.storeSkipped}`);
  }
  const totals = reports.reduce(
    (t, r) => ({
      ...t,
      scanned: t.scanned + r.scanned,
      candidates: t.candidates + r.candidates,
      repaired: t.repaired + r.repaired,
      unresolved: t.unresolved + r.unresolved,
      errors: t.errors + r.errors.length + (r.storeSkipped === 'error' ? 1 : 0),
    }),
    {
      storesVisited: reports.length,
      scanned: 0,
      candidates: 0,
      repaired: 0,
      unresolved: 0,
      errors: 0,
      byReason,
    }
  );
  return { dryRun: opts.dryRun, stores: reports, totals, nextCursor };
}
