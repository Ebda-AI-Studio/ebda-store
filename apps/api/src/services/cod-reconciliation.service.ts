/**
 * COD reconciliation (SP7): the `cod_remittances` ledger plus the per-shipment match.
 *
 * Remittance lines are facts (what a carrier's settlement statement says); whether a shipment
 * is settled, partial or mismatched is COMPUTED from them on every read by the pure matcher in
 * `lib/cod-reconciliation.ts`, so it can never go stale. Both methods run inside the caller's
 * store scope (the admin routes' tenant context).
 */
import { prisma } from '@ebda/database';
import { COD_VOIDED_CASH_ALERT } from '@ebda/shared';
import { storeDb, storeStock } from '../lib/repo-factory';
import { deferAfterTenantCommit } from '../lib/after-tenant-commit';
import { inngest } from '../lib/inngest/client';
import logger from '../lib/logger';
import { sendAlert } from './alerts.service';
import { alertCodRepost } from '../lib/accounting/cod-repost-alerts';
import { courierReceiptUnappliedBody } from '../lib/accounting/books-alert-texts';
import { AppError } from '../middleware/error-handler';
import {
  parseSettlementCsv,
  reconcileShipment,
  summarize,
  type ReconResult,
  type ReconStatus,
  type ReconSummary,
} from '../lib/cod-reconciliation';

/** Largest statement accepted in one upload. */
export const MAX_SETTLEMENT_ROWS = 5000;

export interface ReconRow {
  shipmentId: string;
  orderId: string;
  orderNumber: string;
  carrier: string;
  carrierName: string | null;
  trackingNumber: string | null;
  shipmentStatus: string;
  deliveredAt: string | null;
  lines: Array<{
    id: string;
    grossAmount: number;
    feeAmount: number;
    netAmount: number;
    remittedAt: string;
    batchId: string | null;
    source: string;
  }>;
  result: ReconResult;
}

/** Most rows one report reads; past it the report says so instead of reconciling a partial set (M-101). */
export const COD_REPORT_MAX_SHIPMENTS = 5000;
export const COD_REPORT_MAX_LINES = 20000;

export interface ReconReport {
  /** `null` when the report was capped: totals over a partial set would read as truth (unknown, not zero). */
  summary: ReconSummary | null;
  /** Which read hit its cap, or `null` when the report is complete. */
  truncated: { shipments: boolean; lines: boolean } | null;
  rows: ReconRow[];
  total: number;
  unmatched: Array<{
    id: string;
    carrier: string;
    trackingNumber: string;
    grossAmount: number;
    feeAmount: number;
    netAmount: number;
    remittedAt: string;
  }>;
}

export class CodReconciliationService {
  /**
   * Undo a courier statement import by its batch journal entry (shape C, Ruling PAYOUT-UNDO-1): the entry and the receipt
   * applications that depend on it are reversed, the lines are freed for a re-import. StoreDO stores only (Postgres is
   * removed in production and a Postgres store never had a COD ledger entry).
   */
  async undoImport(storeId: string, entryId: string, reason: string, userId: string | undefined) {
    const stock = await storeStock(storeId);
    if (!stock)
      throw new AppError(409, 'UNDO_UNSUPPORTED', 'This store has no courier statement ledger');
    return stock.undoCodImport({ entryId, reason, userId: userId ?? null });
  }

  /**
   * Import a carrier's COD settlement statement (CSV). Idempotent: a line already imported
   * (same reference, or same tracking/date/amounts) is counted as a duplicate and changes
   * nothing. A line for a tracking number the store does not know is kept as `unmatched` and
   * shown, never dropped; it matches as soon as that shipment exists.
   */
  async importSettlement(
    storeId: string,
    carrier: string,
    csv: string,
    opts: { source?: string } = {}
  ) {
    if (!carrier)
      throw new AppError(400, 'INVALID_CARRIER', 'Choose the carrier of this statement');
    const parsed = parseSettlementCsv(csv, carrier);
    if (parsed.rows.length > MAX_SETTLEMENT_ROWS) {
      throw new AppError(
        413,
        'STATEMENT_TOO_LARGE',
        `At most ${MAX_SETTLEMENT_ROWS} lines per upload`
      );
    }
    if (parsed.rows.length === 0) {
      return {
        inserted: 0,
        duplicates: 0,
        unmatched: 0,
        settled: [],
        flagged: [],
        rejected: parsed.rejected,
      };
    }

    // A store on its Durable Object keeps its remittance lines there, beside the shipments they reference (Ruling CF-R7-2):
    // matching and insert are one section, so a line never points at a shipment that is not in the store.
    const stock = await storeStock(storeId);
    if (stock) {
      const r = await stock.importCodRemittances({
        carrier,
        source: opts.source ?? 'csv',
        rows: parsed.rows.map(x => ({
          trackingNumber: x.trackingNumber,
          lineRef: x.lineRef,
          batchId: x.batchId ?? null,
          grossAmount: x.grossAmount,
          feeAmount: x.feeAmount,
          netAmount: x.netAmount,
          remittedAt: x.remittedAt,
        })),
      });
      // S3-O7: the same post-payment fan-out as a COD order paid on delivery (journal posting); idempotent per order.
      // Deferred to the request's commit (a scope exists on the route) and awaited, so it is neither fired inside an open
      // transaction nor dropped when the response returns (same as order.service's codCollectedOnDelivery).
      await Promise.all(
        r.settled.map(o =>
          deferAfterTenantCommit('cod.statementSettled', () =>
            inngest.send({
              name: 'order/created',
              data: { orderId: o.orderId, storeId, paymentMethod: 'cod', locale: undefined },
            })
          ).catch((err: unknown) =>
            logger.error({ err, orderId: o.orderId }, '[cod-statement] fan-out enqueue failed')
          )
        )
      );
      // The statement lines are booked either way (an external money fact is never refused). What the ledger could not take
      // is alerted (counts and codes only, never row content) and the response says truthfully that posting is pending.
      const j = r.journal;
      const store = { id: storeId, name: storeId };
      if (j.skipped === 'post_failed')
        void sendAlert({
          level: 'p1',
          scope: 'store',
          store,
          source: 'cod.remittance.journal.pending',
          title: 'Courier statement booked but NOT in the ledger yet',
          body: `${j.lineCount} remittance line(s) from ${carrier} are recorded but have no journal entry (${j.skipped}${j.errorCode ? ` ${j.errorCode}` : ''}). They are retried by the next import and the nightly close.`,
        });
      else if (j.skipped === 'accounting_disabled')
        void sendAlert({
          level: 'info',
          scope: 'store',
          store,
          source: 'cod.remittance.accounting.disabled',
          title: 'Courier statement imported while accounting is off',
          body: `${j.lineCount} remittance line(s) from ${carrier} are recorded but not in the ledger because accounting is off for this store. They are NOT posted retroactively: lines created before the ledger started are reported, never posted.`,
        });
      // A courier collected cash for an order that is cancelled or refunded: booked in full, never paid onto the order, and the
      // merchant is told (the order timeline has the event; this is the page). Counts only, never row content.
      const closed = r.flagged.filter(f => f.reason === 'order_closed');
      if (closed.length > 0)
        void sendAlert({
          level: 'p1',
          scope: 'store',
          store,
          source: 'cod.remittance.order_closed',
          title: 'A courier collected cash for a cancelled or unrefunded closed order',
          body: `${closed.length} statement line(s) from ${carrier} are for orders that are cancelled, or refunded without the customer being fully paid back. The cash is booked as a courier receipt and NOT applied to the order. The right step differs per order: the statement result says it for each one.`,
        });
      const voided = r.flagged.filter(f => f.reason === 'order_voided');
      if (voided.length > 0)
        void sendAlert({
          level: 'p1',
          scope: 'store',
          store,
          source: 'cod.remittance.order_voided',
          title: COD_VOIDED_CASH_ALERT,
          body: `${voided.length} statement line(s) from ${carrier} were booked as courier receipts and not applied to the orders. ${COD_VOIDED_CASH_ALERT}. The right step differs per order: the statement result says it for each one.`,
        });
      const alreadyRefunded = r.flagged.filter(f => f.reason === 'order_refunded');
      if (alreadyRefunded.length > 0)
        void sendAlert({
          level: 'info',
          scope: 'store',
          store,
          source: 'cod.remittance.order_refunded',
          title: 'A courier collected cash for an order already refunded',
          body: `${alreadyRefunded.length} statement line(s) from ${carrier} are for orders whose customer was already refunded. The cash is booked as a courier receipt and NOT applied to the order. Information only: no refund is needed. Each order's timeline has the line.`,
        });
      if (r.heldDuplicates.length > 0)
        void sendAlert({
          level: 'info',
          scope: 'store',
          store,
          source: 'cod.remittance.suspected.duplicate',
          title: 'Courier statement lines look like duplicates',
          body: `${r.heldDuplicates.length} line(s) from ${carrier} repeat an earlier line (${r.heldDuplicates.filter(h => !h.matched).length} match no shipment). They are posted as unapplied receipts for review, not applied to an order.`,
        });
      const applyErrors = r.receiptApplyErrors ?? []; // an older StoreDO answers without the field
      if (applyErrors.length > 0)
        void sendAlert({
          level: 'p1',
          scope: 'store',
          store,
          source: 'cod.remittance.receipt.apply.failed',
          title: 'A courier receipt could not be applied to its paid order',
          body: courierReceiptUnappliedBody({
            count: applyErrors.length,
            carrier,
            codes: [...new Set(applyErrors.map(e => e.code))],
          }),
        });
      await alertCodRepost(store, r.reposted);
      return { ...r, rejected: parsed.rejected };
    }

    const trackings = [...new Set(parsed.rows.map(r => r.trackingNumber))];
    const shipments = await (
      await storeDb(storeId)
    ).shipment.findMany({
      where: { storeId, carrier, trackingNumber: { in: trackings } },
      select: { id: true, trackingNumber: true },
    });
    const byTracking = new Map(shipments.map(s => [s.trackingNumber as string, s.id]));

    const created = await prisma.codRemittance.createMany({
      data: parsed.rows.map(r => ({
        storeId,
        shipmentId: byTracking.get(r.trackingNumber) ?? null,
        carrier,
        trackingNumber: r.trackingNumber,
        lineRef: r.lineRef,
        batchId: r.batchId ?? null,
        grossAmount: r.grossAmount,
        feeAmount: r.feeAmount,
        netAmount: r.netAmount,
        remittedAt: r.remittedAt,
        source: opts.source ?? 'csv',
      })),
      skipDuplicates: true,
    });
    return {
      inserted: created.count,
      duplicates: parsed.rows.length - created.count,
      unmatched: parsed.rows.filter(r => !byTracking.has(r.trackingNumber)).length,
      // S3-O7 settles on the StoreDO only (Postgres is removed in production); the same shape keeps the two backends in parity
      settled: [],
      flagged: [],
      rejected: parsed.rejected,
    };
  }

  /** Every COD shipment of the store with its match, the store totals, and unmatched lines. */
  async getReport(
    storeId: string,
    opts: { carrier?: string; status?: ReconStatus | 'flagged'; page?: number; limit?: number } = {}
  ): Promise<ReconReport> {
    const page = Math.max(1, opts.page ?? 1);
    const limit = Math.min(100, Math.max(1, opts.limit ?? 25));

    const [shipmentsRead, linesRead] = await Promise.all([
      (await storeDb(storeId)).shipment.findMany({
        where: {
          storeId,
          status: { notIn: ['creation_failed', 'creating'] },
          OR: [{ codAmount: { gt: 0 } }, { codRemittances: { some: {} } }],
          ...(opts.carrier ? { carrier: opts.carrier } : {}),
        },
        select: {
          id: true,
          orderId: true,
          carrier: true,
          carrierName: true,
          trackingNumber: true,
          status: true,
          codAmount: true,
          statusHistory: true,
          order: { select: { orderNumber: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: COD_REPORT_MAX_SHIPMENTS + 1,
      }),
      (await storeDb(storeId)).codRemittance.findMany({
        where: {
          storeId,
          // an undone import's lines are kept for the audit trail but are no longer collected cash
          NOT: { source: { endsWith: ':undone' } },
          ...(opts.carrier ? { carrier: opts.carrier } : {}),
        },
        orderBy: { remittedAt: 'asc' },
        take: COD_REPORT_MAX_LINES + 1,
      }),
    ]);
    const capped = {
      shipments: shipmentsRead.length > COD_REPORT_MAX_SHIPMENTS,
      lines: linesRead.length > COD_REPORT_MAX_LINES,
    };
    const shipments = shipmentsRead.slice(0, COD_REPORT_MAX_SHIPMENTS);
    const lines = linesRead.slice(0, COD_REPORT_MAX_LINES);

    // A line belongs to its shipment by id, or (when it was imported before the shipment
    // existed) by carrier + tracking number.
    const idOf = new Map(shipments.map(s => [s.id, s.id]));
    const byTracking = new Map(
      shipments.filter(s => s.trackingNumber).map(s => [`${s.carrier}|${s.trackingNumber}`, s.id])
    );
    const linesOf = new Map<string, typeof lines>();
    const unmatched: typeof lines = [];
    for (const l of lines) {
      const sid =
        (l.shipmentId && idOf.get(l.shipmentId)) ||
        byTracking.get(`${l.carrier}|${l.trackingNumber}`);
      if (!sid) {
        unmatched.push(l);
        continue;
      }
      const arr = linesOf.get(sid) ?? [];
      arr.push(l);
      linesOf.set(sid, arr);
    }

    const all: ReconRow[] = shipments.map(s => {
      const own = linesOf.get(s.id) ?? [];
      const history = Array.isArray(s.statusHistory) ? (s.statusHistory as any[]) : [];
      const delivered = [...history].reverse().find(h => h?.status === 'delivered');
      return {
        shipmentId: s.id,
        orderId: s.orderId,
        orderNumber: s.order.orderNumber,
        carrier: s.carrier,
        carrierName: s.carrierName,
        trackingNumber: s.trackingNumber,
        shipmentStatus: s.status,
        deliveredAt: delivered?.timestamp ?? null,
        lines: own.map(l => ({
          id: l.id,
          grossAmount: l.grossAmount,
          feeAmount: l.feeAmount,
          netAmount: l.netAmount,
          remittedAt: l.remittedAt.toISOString(),
          batchId: l.batchId,
          source: l.source,
        })),
        result: reconcileShipment({ expected: s.codAmount, shipmentStatus: s.status, lines: own }),
      };
    });

    const isTruncated = capped.shipments || capped.lines;
    const summary = isTruncated
      ? null
      : summarize(
          all.map(r => r.result),
          unmatched
        );
    const filtered = all.filter(r =>
      !opts.status
        ? true
        : opts.status === 'flagged'
          ? r.result.flagged
          : r.result.status === opts.status
    );
    return {
      summary,
      truncated: isTruncated ? capped : null,
      rows: filtered.slice((page - 1) * limit, page * limit),
      total: filtered.length,
      unmatched: unmatched.map(l => ({
        id: l.id,
        carrier: l.carrier,
        trackingNumber: l.trackingNumber,
        grossAmount: l.grossAmount,
        feeAmount: l.feeAmount,
        netAmount: l.netAmount,
        remittedAt: l.remittedAt.toISOString(),
      })),
    };
  }
}

export const codReconciliationService = new CodReconciliationService();
