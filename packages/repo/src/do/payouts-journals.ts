import { type SyncSql } from './sync-sql';
import { healableAccountId, postEntry, PROVIDER_TO_CASH_CODE, type JournalLine } from './ledger';
import { MoneyError } from './sync-sql';

/**
 * Courier COD remittance postings on the StoreDO (plan docs/plans/2026-11-14-gateway-payout-postings.md, journal shape B).
 *
 * A courier statement import moves cash out of the COD clearing account into the bank and books the courier's fee, in ONE
 * balanced entry per import (source `cod_remittance`, sourceId `cod_import:<first new remittance id>`):
 *
 *     DR 1030 Bank Main                 sum(net)    over the NEW, non-duplicate lines
 *     DR 5700 Courier                   sum(fee)
 *     CR 1020 Cash COD                  per line: the part of its gross the order's COD receivable can absorb
 *     CR 2170 Unapplied Settlement      per line: the rest (unmatched tracking, unpaid / cancelled / refunded order, or a
 *                                       remittance bigger than what the sale debited to 1020)
 *
 * Rules that make it safe to call from the import section (Ruling PAYOUT-COD-1 .. 4, house rule M13 "never abort a write on
 * an external money fact: record, clamp, alert"):
 *   - it runs in the SAME section as the line inserts, so a line is never booked without its entry or the other way round;
 *   - a line is never refused for being unexpected: it is booked in `cod_remittances` first and only its BOOKKEEPING is
 *     clamped (the overpaying part goes to 2170, never above the order's 1020 receivable, so 1020 cannot go negative for an
 *     order because of a courier); every line's ledger lines carry `refTable 'cod_remittances'` + the remittance id, so
 *     "a line with no entry" is a query;
 *   - suspected-duplicate lines (S3-O7) never reach the ledger until the merchant confirms them;
 *   - a batch whose net is negative (the carrier invoices instead of paying) is NOT posted and is reported, never forced;
 *   - a missing system account is healed from the template row; any failure inside the posting is caught and reported
 *     (`post_failed`), the import itself stands;
 *   - a store with accounting off posts nothing; replaying an import posts nothing (no new lines => no entry, and the entry
 *     is also keyed, `(store, source, source_id)`).
 * Amounts are integer piastres; every line is store-scoped.
 */

/** A remittance line booked by THIS import (already inserted into cod_remittances in the caller's section). */
export interface BookedCodLine {
  remittanceId: string;
  shipmentId: string | null;
  gross: number;
  fee: number;
  net: number;
  remittedAt: number;
  suspectedDuplicate: boolean;
}

interface CodRemittanceEntryLine {
  remittanceId: string;
  gross: number;
  fee: number;
  net: number;
  /** the part of `gross` credited to 1020 (the rest, `gross - applied`, goes to 2170) */
  applied: number;
}

type CodRemittanceEntryPlan =
  | {
      ok: true;
      bank: number;
      fees: number;
      applied: number;
      unapplied: number;
      lines: Array<{
        code: '1030' | '5700' | '1020' | '2170';
        debit: number;
        credit: number;
        remittanceId?: string;
      }>;
    }
  | { ok: false; reason: 'no_lines' | 'negative_net_batch' | 'zero_batch' };

/**
 * The pure shape of shape B: no database, asserts DR = CR. Zero-amount lines are not emitted (a journal line is debit XOR
 * credit). `applied` per line is clamped into `[0, gross]` here too, so a caller bug cannot unbalance the entry.
 */
// pq-allow(unused-export): the pure shape, pinned by packages/repo/test/do-cod-remittance-journal.test.ts (property test)
export function buildCodRemittanceEntry(
  input: readonly CodRemittanceEntryLine[]
): CodRemittanceEntryPlan {
  if (input.length === 0) return { ok: false, reason: 'no_lines' };
  let bank = 0;
  let fees = 0;
  let applied = 0;
  let unapplied = 0;
  const credits: Array<{ code: '1020' | '2170'; credit: number; remittanceId: string }> = [];
  for (const l of input) {
    for (const n of [l.gross, l.fee, l.net, l.applied])
      if (!Number.isSafeInteger(n)) throw new MoneyError('JOURNAL_BAD_AMOUNT', 'piastres', 400);
    if (l.gross < 0 || l.fee < 0 || l.net !== l.gross - l.fee)
      throw new MoneyError('JOURNAL_BAD_AMOUNT', 'remittance line', 400);
    const a = Math.min(Math.max(l.applied, 0), l.gross);
    bank += l.net;
    fees += l.fee;
    applied += a;
    unapplied += l.gross - a;
    if (a > 0) credits.push({ code: '1020', credit: a, remittanceId: l.remittanceId });
    if (l.gross - a > 0)
      credits.push({ code: '2170', credit: l.gross - a, remittanceId: l.remittanceId });
  }
  if (bank < 0) return { ok: false, reason: 'negative_net_batch' };
  if (bank === 0 && fees === 0 && applied === 0 && unapplied === 0)
    return { ok: false, reason: 'zero_batch' };
  const lines: Array<{
    code: '1030' | '5700' | '1020' | '2170';
    debit: number;
    credit: number;
    remittanceId?: string;
  }> = [];
  if (bank > 0) lines.push({ code: '1030', debit: bank, credit: 0 });
  if (fees > 0) lines.push({ code: '5700', debit: fees, credit: 0 });
  for (const c of credits)
    lines.push({ code: c.code, debit: 0, credit: c.credit, remittanceId: c.remittanceId });
  const dr = lines.reduce((s, l) => s + l.debit, 0);
  const cr = lines.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) throw new MoneyError('JOURNAL_UNBALANCED', `DR=${dr} CR=${cr}`, 400);
  return { ok: true, bank, fees, applied, unapplied, lines };
}

interface CodRemittanceJournalResult {
  posted: boolean;
  /** why nothing was posted: a normal skip or a flagged one the caller must report */
  skipped?:
    | 'accounting_disabled'
    | 'no_new_lines'
    | 'zero_batch'
    | 'negative_net_batch'
    | 'post_failed';
  entryId?: string;
  entryNumber?: string;
  /** DR 1030 */
  bank: number;
  /** DR 5700 */
  fees: number;
  /** CR 1020 */
  applied: number;
  /** CR 2170 */
  unapplied: number;
  /** the lines the entry carries (the non-duplicate ones) */
  lineCount: number;
  /** set with `post_failed`: the error code, never the message (no row content in logs) */
  errorCode?: string;
}

const none = (skipped: CodRemittanceJournalResult['skipped'], lineCount = 0, errorCode?: string) =>
  ({
    posted: false,
    skipped,
    bank: 0,
    fees: 0,
    applied: 0,
    unapplied: 0,
    lineCount,
    ...(errorCode ? { errorCode } : {}),
  }) satisfies CodRemittanceJournalResult;

/**
 * The 1020 receivable one remittance line may clear: the order must be paid by COD and still live, and the cap is what its
 * sale debited to 1020 (`total - wallet_amount`) minus what earlier remittance entries already credited for it (reversed
 * entries net out: their mirror lines swap debit and credit). `null` = nothing to apply (the line goes to 2170 in full).
 */
function codReceivable(
  db: SyncSql,
  storeId: string,
  shipmentId: string,
  cod1020: string
): { orderId: string; cap: number } | null {
  const sh = db.all('SELECT order_id FROM shipments WHERE id = ? AND store_id = ?', [
    shipmentId,
    storeId,
  ])[0];
  if (!sh) return null;
  const o = db.all(
    'SELECT id, status, payment_status, total, wallet_amount FROM orders WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
    [sh.order_id, storeId]
  )[0];
  if (!o || o.payment_status !== 'paid' || o.status === 'cancelled' || o.status === 'refunded')
    return null;
  const provider = db.all(
    "SELECT provider FROM payments WHERE order_id = ? AND status = 'completed' ORDER BY created_at LIMIT 1",
    [o.id]
  )[0]?.provider as string | undefined;
  if (PROVIDER_TO_CASH_CODE[provider ?? 'cod'] !== '1020') return null;
  const credited = db.all(
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS s
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
       JOIN cod_remittances r ON r.id = l.ref_id AND r.store_id = ?1
       JOIN shipments s ON s.id = r.shipment_id AND s.store_id = ?1
      WHERE l.ref_table = 'cod_remittances' AND l.account_id = ?3 AND s.order_id = ?2`,
    [storeId, o.id, cod1020]
  )[0].s as number;
  const cap = (o.total as number) - ((o.wallet_amount as number) ?? 0) - credited;
  return { orderId: o.id as string, cap: Math.max(cap, 0) };
}

/**
 * Post the entry for the lines one import booked. Call it inside the import's section, after every line (and S3-O7's order
 * settlement) is written. Never throws for a money fact: see the module comment.
 */
export function journalCodRemittanceImport(
  db: SyncSql,
  storeId: string,
  a: { carrier: string; lines: readonly BookedCodLine[]; now?: number }
): CodRemittanceJournalResult {
  const now = a.now ?? Date.now();
  const eligible = a.lines.filter(l => !l.suspectedDuplicate);
  if (eligible.length === 0) return none('no_new_lines');
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    storeId,
  ])[0];
  if (!cfg || !cfg.accounting_enabled) return none('accounting_disabled', eligible.length);
  try {
    const cod1020 = healableAccountId(db, storeId, '1020', now);
    const appliedPerOrder = new Map<string, number>();
    const planLines = eligible.map(l => {
      let applied = 0;
      const rec = l.shipmentId ? codReceivable(db, storeId, l.shipmentId, cod1020) : null;
      if (rec) {
        const room = rec.cap - (appliedPerOrder.get(rec.orderId) ?? 0);
        applied = Math.min(l.gross, Math.max(room, 0));
        appliedPerOrder.set(rec.orderId, (appliedPerOrder.get(rec.orderId) ?? 0) + applied);
      }
      return {
        remittanceId: l.remittanceId,
        gross: l.gross,
        fee: l.fee,
        net: l.net,
        applied,
      };
    });
    const plan = buildCodRemittanceEntry(planLines);
    if (!plan.ok)
      return none(plan.reason === 'no_lines' ? 'no_new_lines' : plan.reason, eligible.length);

    const ids = {
      '1030': healableAccountId(db, storeId, '1030', now),
      '5700': healableAccountId(db, storeId, '5700', now),
      '1020': cod1020,
      '2170': healableAccountId(db, storeId, '2170', now),
    };
    const memo: Record<string, string> = {
      '1030': `COD remittance (${a.carrier}) paid to bank`,
      '5700': `Courier fee (${a.carrier})`,
      '1020': `COD cash remitted by ${a.carrier}`,
      '2170': `Remitted by ${a.carrier}, no paid COD order to clear yet`,
    };
    const lines: JournalLine[] = plan.lines.map(l => ({
      accountId: ids[l.code],
      debit: l.debit,
      credit: l.credit,
      lineMemo: memo[l.code],
      ...(l.remittanceId ? { refTable: 'cod_remittances', refId: l.remittanceId } : {}),
    }));
    const r = postEntry(db, {
      storeId,
      source: 'cod_remittance',
      sourceId: `cod_import:${eligible[0].remittanceId}`,
      memo: `COD remittance — ${a.carrier} (${eligible.length} lines)`,
      memoAr: `تحصيل الدفع عند الاستلام — ${a.carrier} (${eligible.length} سطر)`,
      postedAt: Math.max(...eligible.map(l => l.remittedAt)),
      lines,
      now,
    });
    return {
      posted: r.created,
      entryId: r.entry.id,
      entryNumber: r.entry.entryNumber,
      bank: plan.bank,
      fees: plan.fees,
      applied: plan.applied,
      unapplied: plan.unapplied,
      lineCount: eligible.length,
    };
  } catch (e) {
    return none('post_failed', eligible.length, e instanceof MoneyError ? e.code : 'UNKNOWN');
  }
}
