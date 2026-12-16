import { MoneyError, type SyncSql } from './sync-sql';
import {
  orderRefundFigures,
  postEntry,
  refundExcessOrders,
  refundVatAgainstDocuments,
  type JournalLine,
} from './ledger';
import { replayRefundJournals } from './returns';

/**
 * Repair of the whole-sale reversal of a part refund (live defect, Amelia JE-2026-000031: the sale of 160 reversed whole for a
 * refund of 100). Design: docs/plans/2026-12-16-refund-correction-books.md (v2, independent design review).
 *
 *  1. `<orderId>:correction` RE-POSTS the sale's lines exactly: the whole reversal then reverses a sale that is back in force.
 *  2. Every recorded refund that has no entry is booked through its ORDINARY path (`replayRefundJournals`: the refund's own
 *     splitter, the account of its refund method, its wallet / store-credit legs, its own key), so the result is what a control
 *     order refunded the ordinary way gets. This repair has no splitter of its own.
 *  3. It posts only if it adds up: the books then reverse exactly what the records say was refunded, and the VAT booked for each
 *     refund equals the VAT of its refund document. Otherwise nothing is posted and the order is reported with a reason.
 *  4. All of it for one order runs in ONE transaction. The dry run runs the same code and rolls it back, so its figures (and their
 *     `digest`) ARE what a real run would post; a real run refuses (`changed_since_dry_run`) when they differ.
 * It never edits or deletes a ledger row. Not corrected, only reported: a sale paid from the customer wallet, an order with a refund
 * inside the grace window (its own event may still be queued), and anything that does not add up.
 */
export interface RefundExcessCorrection {
  orderId: string;
  /** Piastres the books reversed beyond the recorded refunds. */
  excess: number;
  /** The sale re-posted by the correction entry, account code by account code; empty when `skipped`. */
  lines: Array<{ code: string; debit: number; credit: number }>;
  /** The refunds booked through their ordinary path by this repair, entry by entry. */
  rebooked: Array<{
    sourceId: string;
    lines: Array<{ code: string; debit: number; credit: number }>;
  }>;
  /** Identifies the figures above: a real run must be given the digest its dry run returned. */
  digest: string;
  /** Written (false in a dry run, or when skipped). */
  posted: boolean;
  entryNumber?: string;
  /** Not corrected, and why. */
  skipped?:
    | 'sale_not_reversed'
    | 'no_sale_lines'
    | 'wallet_paid_sale'
    | 'return_in_grace_window'
    | 'refunds_do_not_add_up'
    | 'vat_differs_from_document'
    | 'changed_since_dry_run'
    | 'not_in_dry_run';
  /** The defect run also issued a whole-order credit note: a separate finding for the tax side (this repair never edits a document). */
  wholeCreditNote: boolean;
  /** The COGS entry of the order is reversed too: the stock side needs a look, this repair does not touch it. */
  cogsReversed: boolean;
}

type Lines = Array<{ code: string; debit: number; credit: number }>;

/** Stops one order's transaction (rolled back) with the outcome to report. */
class Stop extends Error {
  constructor(readonly outcome: Partial<RefundExcessCorrection>) {
    super('refund-correction-stop');
  }
}

function digestOf(value: unknown): string {
  // two FNV-1a passes with different seeds: an identity for "the same figures", not a security hash
  const s = JSON.stringify(value);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ s.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

const entryLines = (db: SyncSql, entryId: string, storeId: string): Lines =>
  db
    .all(
      `SELECT a.code AS code, l.debit AS debit, l.credit AS credit
         FROM journal_lines l JOIN accounts a ON a.id = l.account_id AND a.store_id = ?2
        WHERE l.entry_id = ?1 ORDER BY l.rowid`,
      [entryId, storeId]
    )
    .map(r => ({ code: r.code as string, debit: Number(r.debit), credit: Number(r.credit) }));

export function correctRefundExcess(
  db: SyncSql,
  a: {
    storeId: string;
    orderId?: string;
    dryRun: boolean;
    now?: number;
    /** A refund completed within this many ms is left alone (its own event may still be queued). Default 1 hour. */
    graceMs?: number;
    /** A real run: the digest each order's dry run returned, by order id. */
    expect?: Record<string, string>;
  }
): RefundExcessCorrection[] {
  const now = a.now ?? Date.now();
  const graceMs = a.graceMs ?? 3_600_000;
  if (!a.dryRun && (!a.expect || typeof a.expect !== 'object'))
    throw new MoneyError('BAD_ARGS', 'a real run needs the digests of its dry run (expect)', 400);
  const results: RefundExcessCorrection[] = [];
  for (const f of refundExcessOrders(db, a.storeId, a.orderId)) {
    const exists = (sql: string, p: unknown[]) => db.all(sql, p).length > 0;
    const base: RefundExcessCorrection = {
      orderId: f.orderId,
      excess: f.excess,
      lines: [],
      rebooked: [],
      digest: '',
      posted: false,
      wholeCreditNote: exists(
        `SELECT 1 FROM fiscal_documents WHERE store_id = ?1 AND order_id = ?2 AND refund_ref = ?3 LIMIT 1`,
        [a.storeId, f.orderId, `order:${f.orderId}:full`]
      ),
      cogsReversed: exists(
        `SELECT 1 FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2 AND status = 'reversed'`,
        [a.storeId, `${f.orderId}:cogs`]
      ),
    };
    const skip = (skipped: NonNullable<RefundExcessCorrection['skipped']>) =>
      results.push({ ...base, skipped });
    if (f.saleStatus !== 'reversed') {
      skip('sale_not_reversed');
      continue;
    }
    const sale = db.all(
      `SELECT l.account_id AS account_id, a.code AS code, l.debit AS debit, l.credit AS credit, l.line_memo AS memo
         FROM journal_lines l JOIN accounts a ON a.id = l.account_id AND a.store_id = ?2
        WHERE l.entry_id = ?1 ORDER BY l.rowid`,
      [f.saleId, a.storeId]
    );
    if (sale.length === 0) {
      skip('no_sale_lines');
      continue;
    }
    // a sale paid (even in part) from the customer wallet needs a person's look: reported, not touched
    if (sale.some(l => l.code === '2150' && Number(l.debit) > 0)) {
      skip('wallet_paid_sale');
      continue;
    }
    if (
      exists(
        `SELECT 1 FROM returns WHERE store_id = ?1 AND order_id = ?2 AND status = 'completed' AND updated_at > ?3 LIMIT 1`,
        [a.storeId, f.orderId, now - graceMs]
      )
    ) {
      skip('return_in_grace_window');
      continue;
    }
    if (!a.dryRun && !a.expect![f.orderId]) {
      skip('not_in_dry_run');
      continue;
    }

    try {
      const out = db.transactionSync(() => {
        const before = Number(
          db.all('SELECT COALESCE(MAX(rowid), 0) AS r FROM journal_entries', [])[0]?.r
        );
        const lines: JournalLine[] = sale.map(l => ({
          accountId: l.account_id as string,
          debit: Number(l.debit),
          credit: Number(l.credit),
          lineMemo: (l.memo as string | null) ?? 'sale restored',
          refTable: 'orders',
          refId: f.orderId,
        }));
        const posted = postEntry(db, {
          storeId: a.storeId,
          source: 'order',
          sourceId: `${f.orderId}:correction`,
          memo: 'Correction: the sale restored (its refund entry reversed more than was refunded)',
          lines,
          now,
        });
        replayRefundJournals(db, { storeId: a.storeId, orderId: f.orderId, now });

        const fig = orderRefundFigures(db, a.storeId, f.orderId);
        if (!fig || fig.excess !== 0) throw new Stop({ skipped: 'refunds_do_not_add_up' });
        if (refundVatAgainstDocuments(db, a.storeId, f.orderId).length > 0)
          throw new Stop({ skipped: 'vat_differs_from_document' });

        const rebooked = db
          .all(
            `SELECT id, source_id FROM journal_entries WHERE store_id = ?1 AND rowid > ?2 AND id <> ?3 ORDER BY rowid`,
            [a.storeId, before, posted.entry.id]
          )
          .map(e => ({
            sourceId: e.source_id as string,
            lines: entryLines(db, e.id as string, a.storeId),
          }));
        const shown = entryLines(db, posted.entry.id, a.storeId);
        const digest = digestOf({ orderId: f.orderId, shown, rebooked });
        if (a.dryRun) throw new Stop({ lines: shown, rebooked, digest });
        if (a.expect![f.orderId] !== digest) throw new Stop({ skipped: 'changed_since_dry_run' });
        return { shown, rebooked, digest, entryNumber: posted.entry.entryNumber };
      });
      results.push({
        ...base,
        lines: out.shown,
        rebooked: out.rebooked,
        digest: out.digest,
        posted: true,
        entryNumber: out.entryNumber,
      });
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      results.push({ ...base, ...e.outcome });
    }
  }
  return results;
}
