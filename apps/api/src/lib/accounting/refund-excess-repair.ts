/**
 * Refund-excess repair: re-book what a whole-sale reversal took beyond the refunds (register: Amelia order ORD-TPBNXA-IKWM3,
 * sale JE-2026-000028 reversed whole by JE-2026-000031 for a refund of EGP 100 on a sale of 160).
 *
 *  - Posts ONE correcting entry per order, `<orderId>:correction`, through the store's money op `journalCorrectExcess`: Dr the
 *    sale's tender, Cr its revenue / tax lines (shipping first) for the excess. No ledger row is edited or deleted.
 *  - The daily excess check subtracts that entry, so a corrected order leaves the list; a manual journal entry would not.
 *  - DRY-RUN by default: reports the lines it would post and writes nothing. A real run needs ONE storeId (400); an
 *    unresolved storeId is a 404. `orderId` narrows the run to one order.
 *  - Idempotent: a second run finds the entry and the order is no longer in excess.
 *  - Only the sale-reversed shape is corrected; anything else is listed as `skipped`. An order whose COGS entry is also
 *    reversed is flagged `cogsReversed` (the stock side needs a look; this repair never touches it).
 *  - Tenant scope: only the store-scoped money client (`storeMoney`).
 */
import { d1All } from '../../services/platform/billing-d1';
import { AppError } from '../../middleware/error-handler';
import { storeMoney } from '../repo-factory';
import logger from '../logger';

type Correction = Awaited<
  ReturnType<NonNullable<Awaited<ReturnType<typeof storeMoney>>>['journalCorrectExcess']>
>['corrections'][number];

export interface RefundExcessStoreReport {
  storeId: string;
  corrections: Correction[];
  error?: string;
}

export interface RefundExcessRepairResult {
  dryRun: boolean;
  stores: RefundExcessStoreReport[];
  totals: { orders: number; posted: number; skipped: number; excessMinor: number; errors: number };
}

export async function runRefundExcessRepair(opts: {
  dryRun: boolean;
  storeId?: string;
  orderId?: string;
}): Promise<RefundExcessRepairResult> {
  // A write never spans stores: a real run names ONE store.
  if (!opts.dryRun && !opts.storeId)
    throw new AppError(400, 'VALIDATION_ERROR', 'storeId is required when dryRun is false');
  const stores = await d1All<{ id: string }>(
    `SELECT id FROM stores WHERE deleted_at IS NULL AND storage_backend = 'do' ${opts.storeId ? 'AND id = ?1' : ''} ORDER BY id`,
    ...(opts.storeId ? [opts.storeId] : [])
  );
  // An explicit store that does not resolve (unknown, deleted, not on its DO) is an error, never "nothing to repair".
  if (opts.storeId && stores.length === 0)
    throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found or not on a Durable Object');
  const reports: RefundExcessStoreReport[] = [];
  for (const { id } of stores) {
    try {
      const money = await storeMoney(id);
      if (!money) {
        reports.push({ storeId: id, corrections: [], error: 'not_do' });
        continue;
      }
      const { corrections } = await money.journalCorrectExcess({
        dryRun: opts.dryRun,
        ...(opts.orderId ? { orderId: opts.orderId } : {}),
      });
      if (corrections.length > 0) reports.push({ storeId: id, corrections });
    } catch (err) {
      logger.error({ storeId: id, err }, 'refund-excess repair: store failed');
      reports.push({
        storeId: id,
        corrections: [],
        error: String((err as { code?: unknown })?.code ?? (err as Error)?.name ?? 'unknown').slice(
          0,
          64
        ),
      });
    }
  }
  const all = reports.flatMap(r => r.corrections);
  return {
    dryRun: opts.dryRun,
    stores: reports,
    totals: {
      orders: all.length,
      posted: all.filter(c => c.posted).length,
      skipped: all.filter(c => c.skipped).length,
      excessMinor: all.reduce((s, c) => s + c.excess, 0),
      errors: reports.filter(r => r.error).length,
    },
  };
}
