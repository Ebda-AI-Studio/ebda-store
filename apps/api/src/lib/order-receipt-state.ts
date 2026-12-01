import logger from './logger';
import { storeMoney, type MoneyClient } from './repo-factory';

type Row = { id: string; paymentStatus: string; payments?: Array<{ provider: string }> | null };

/**
 * The merchant-facing "receipt pending" marker (COD-RECEIPT-PENDING-MARKER-1): per order, `receiptPending` is true exactly
 * when the Durable Object repair predicate selects it (`COD_RECEIPT_PENDING_WHERE` in packages/repo: a paid COD order with no
 * sale document), false otherwise. Derived on every read, never stored. Only a paid order with a COD payment row can be
 * pending, so every other order is answered false without a read.
 *
 * Unknown is not empty: when the state cannot be read (not a DO store, or the read failed) the field is OMITTED for the
 * orders that needed the read, so the UI shows nothing rather than a guessed "pending" or "issued". A failure is logged
 * masked (store id and error class only). Callers opt in for store viewers only: a shopper never sees the merchant's state.
 */
export async function withReceiptPending<T extends Row>(
  storeId: string,
  orders: T[],
  getMoney: (storeId: string) => Promise<MoneyClient | null> = storeMoney
): Promise<Array<T & { receiptPending?: boolean }>> {
  const candidates = new Set(
    orders.filter(
      o => o.paymentStatus === 'paid' && (o.payments ?? []).some(p => p.provider === 'cod')
    )
  );
  const pending = new Set<string>();
  let known = true;
  if (candidates.size > 0) {
    try {
      const money = await getMoney(storeId);
      if (!money) known = false;
      else {
        const ids = [...candidates].map(o => o.id);
        // the DO binds at most 100 parameters per statement: 90 ids a call
        for (let i = 0; i < ids.length; i += 90) {
          const r = await money.codReceiptPending({ orderIds: ids.slice(i, i + 90) });
          for (const id of r.pending) pending.add(id);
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
    return known ? { ...o, receiptPending: pending.has(o.id) } : o;
  });
}
