import { storeMoney } from '../../../lib/repo-factory';

/**
 * Reverse the GL entries of a fully refunded order: the sale entry, its COGS entry and any pro-rata PARTIAL-return adjustment
 * entries posted before the full refund (so the ledger nets to zero). Idempotent: an entry already reversed is skipped; an order
 * never posted is a silent no-op.
 *
 * Every store keeps its books in its own Durable Object (Ruling CF-LEDGER-1), so the whole pass runs there, in one section, in
 * `packages/repo/src/do/ledger.ts` `postRefundJournal`. The old Postgres twin of this function (register row 885) was deleted:
 * the Worker cannot reach Postgres (POSTGRES_REMOVED), and the twin carried the whole-sale reversal bug the DO path had fixed.
 * A store with no money client is a LOUD failure (the caller's job retries and surfaces it), never a silent skip: a refund
 * whose books were not reversed must be seen.
 */
export async function postRefundJournal(args: {
  orderId: string;
  reason?: string;
  /** The event's storeId. The DO reverses only entries of this store's own ledger, so a mismatched (orderId, storeId) reverses nothing. */
  storeId: string;
}): Promise<{ reversed: number }> {
  const money = await storeMoney(args.storeId);
  if (!money) {
    throw new Error(
      `postRefundJournal: store ${args.storeId} has no Durable Object ledger; refusing to skip the refund reversal for order ${args.orderId}`
    );
  }
  return money.journalRefund({ orderId: args.orderId, reason: args.reason });
}
