import logger from './logger';
import { storeMoney, type MoneyClient } from './repo-factory';

type Row = { id: string };
/**
 * The merchant-facing "receipt pending" marker (COD-RECEIPT-PENDING-MARKER-1): per order, `receiptPending` is true exactly
 * when the Durable Object repair predicate selects it (`COD_RECEIPT_PENDING_WHERE` in packages/repo: a paid COD order with no
 * sale document), false otherwise. Derived on every read, never stored. Every order id is put to the DO (no pre-filter here:
 * a second copy of the predicate in this file could drift and answer a confident false).
 *
 * `receiptCanRetry: false` is added to a pending order that was paid before the repair window: no retry reaches it any more.
 *
 * Unknown is not empty: when the state cannot be read (not a DO store, or the read failed) the field is OMITTED for the
 * orders that needed the read, so the UI shows nothing rather than a guessed "pending" or "issued". A failure is logged
 * masked (store id and error class only). Callers opt in for store viewers only: a shopper never sees the merchant's state.
 */
export async function withReceiptPending<T extends Row>(
  storeId: string,
  orders: T[],
  getMoney: (storeId: string) => Promise<MoneyClient | null> = storeMoney
): Promise<Array<T & { receiptPending?: boolean; receiptCanRetry?: boolean }>> {
  const candidates = new Set(orders);
  const pending = new Set<string>();
  const tooOld = new Set<string>();
  let known = true;
  if (candidates.size > 0) {
    try {
      const money = await getMoney(storeId);
      if (!money) known = false;
      else {
        const ids = [...candidates].map(o => o.id);
        const retryAfterMs = codReceiptRepairWindowStart(Date.now());
        // the DO takes at most 90 ids a call
        for (let i = 0; i < ids.length; i += 90) {
          const r = await money.codReceiptPending({ orderIds: ids.slice(i, i + 90), retryAfterMs });
          for (const id of r.pending) {
            pending.add(id);
            if (r.retryable && !r.retryable.includes(id)) tooOld.add(id);
          }
        }
      }
    } catch (err) {
      known = false;
      logger.warn(
        { storeId, kind: err instanceof Error ? err.name : 'unknown' },
        '[order] receipt-pending state unavailable'
      );
    }
  }
  return orders.map(o => {
    if (!candidates.has(o)) return { ...o, receiptPending: false };
    if (!known) return o;
    return {
      ...o,
      receiptPending: pending.has(o.id),
      ...(tooOld.has(o.id) && { receiptCanRetry: false }),
    };
  });
}

/**
 * COD-RECEIPT-ATOMIC-1: how far back a missing receipt is still completed, for the hourly repair job AND the merchant's own
 * retry (one window, so the list never promises a retry the repair would not do). Bounded so a store never gets receipts
 * back-issued for ancient history.
 */
export const COD_RECEIPT_REPAIR_MAX_AGE_DAYS =
  Number(process.env.COD_RECEIPT_REPAIR_MAX_AGE_DAYS) || 30;
/** The oldest collection time a repair started at `nowMs` still reaches. */
export const codReceiptRepairWindowStart = (nowMs: number): number =>
  nowMs - COD_RECEIPT_REPAIR_MAX_AGE_DAYS * 86_400_000;

/**
 * The store's orders whose receipt is pending, for the merchant's list. Null when the state cannot be read (not a DO store, or
 * the read failed): the caller leaves the number out, it never answers 0 for "unknown". A failure is logged masked.
 */
export async function receiptPendingList(
  storeId: string,
  getMoney: (storeId: string) => Promise<MoneyClient | null> = storeMoney
): Promise<Awaited<ReturnType<MoneyClient['codReceiptPendingList']>> | null> {
  try {
    const money = await getMoney(storeId);
    if (!money) return null;
    return await money.codReceiptPendingList({
      retryAfterMs: codReceiptRepairWindowStart(Date.now()),
      take: 50,
    });
  } catch (err) {
    logger.warn(
      { storeId, kind: err instanceof Error ? err.name : 'unknown' },
      '[order] receipt-pending list unavailable'
    );
    return null;
  }
}
