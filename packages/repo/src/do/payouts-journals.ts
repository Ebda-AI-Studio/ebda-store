import { MoneyError, type SyncSql } from './sync-sql';
import {
  healableAccountId,
  postEntry,
  PROVIDER_TO_CASH_CODE,
  standingSale,
  type JournalLine,
} from './ledger';

/**
 * Courier COD remittance postings on the StoreDO (plan docs/plans/2026-11-14-gateway-payout-postings.md, journal shape B).
 *
 * A courier statement import moves cash out of the COD clearing account into the bank and books the courier's fee, in ONE
 * balanced entry per import (source `cod_remittance`, sourceId `cod_import:<first new remittance id>`):
 *
 *     DR 1030 Bank Main                 sum(net) over the lines of the import
 *     DR 5700 Courier                   one line per remittance with a fee (so the line is traceable)
 *     CR 1020 Cash COD                  per line: the part of its gross the order's OPEN 1020 balance can absorb
 *     CR 2170 Unapplied Settlement      per line: the rest (unmatched tracking, unpaid / cancelled / refunded order, a sale that
 *                                       never reached the ledger, or a remittance bigger than the open receivable)
 *
 * Rules that make it safe to call from the import section (Ruling PAYOUT-COD-1 .. 4, house rule M13 "never abort a write on
 * an external money fact: record, clamp, alert"):
 *   - it runs in the SAME section as the line inserts, so a line is never booked without its entry unless the posting itself
 *     fails; then the line stays "pending" (no ledger line references it) and `repostCodRemittances` posts it later;
 *   - a line is never refused for being unexpected: it is booked in `cod_remittances` first and only its BOOKKEEPING is
 *     clamped: the 1020 credit never exceeds what the ledger still holds open on 1020 for that order (sale debit minus
 *     earlier credits, partial returns and refunds included), the rest goes to 2170;
 *   - suspected duplicates (S3-O7) are posted like any other cash (the deposit is real until the merchant says otherwise) but
 *     always report as held for review, and their credit goes to 2170 unless the order still has open 1020 balance;
 *   - a batch whose net is negative (the courier's fees exceed what it collected) posts its shortfall as CR 2180 Courier
 *     Payable (Ruling PAYOUT-COD-4); the bank is never credited for money that has not left it;
 *   - a missing system account is healed from the template row; any failure inside the posting is caught and reported
 *     (`post_failed`), the import itself stands;
 *   - a store with accounting off posts nothing; replaying an import posts nothing (no new lines, and the entry is keyed).
 * Every ledger line of a remittance carries `refTable 'cod_remittances'` + its id, so "a line with no entry" is a query.
 * Amounts are integer piastres; every read and write is store-scoped.
 */

/** A remittance line to post (inserted into cod_remittances by the caller's section). */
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
        code: '1030' | '5700' | '1020' | '2170' | '2180';
        debit: number;
        credit: number;
        remittanceId?: string;
      }>;
      /** CR 2180: the shortfall of a batch whose net is negative (0 otherwise) */
      payable: number;
    }
  | { ok: false; reason: 'no_lines' | 'zero_batch' };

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
  const fee: Array<{ remittanceId: string; debit: number }> = [];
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
    if (l.fee > 0) fee.push({ remittanceId: l.remittanceId, debit: l.fee });
    if (a > 0) credits.push({ code: '1020', credit: a, remittanceId: l.remittanceId });
    if (l.gross - a > 0)
      credits.push({ code: '2170', credit: l.gross - a, remittanceId: l.remittanceId });
  }
  if (bank === 0 && fees === 0 && applied === 0 && unapplied === 0)
    return { ok: false, reason: 'zero_batch' };
  // A negative batch net (the courier's fees exceed what it collected) is a debt to the courier, not money out of the
  // bank: bank stays 0 and the shortfall is a credit to 2180 so DR 5700 (all fees) = CR 1020/2170 (all gross) + CR 2180.
  const payable = bank < 0 ? -bank : 0;
  const lines: Array<{
    code: '1030' | '5700' | '1020' | '2170' | '2180';
    debit: number;
    credit: number;
    remittanceId?: string;
  }> = [];
  if (bank > 0) lines.push({ code: '1030', debit: bank, credit: 0 });
  for (const f of fee)
    lines.push({ code: '5700', debit: f.debit, credit: 0, remittanceId: f.remittanceId });
  for (const c of credits)
    lines.push({ code: c.code, debit: 0, credit: c.credit, remittanceId: c.remittanceId });
  if (payable > 0)
    lines.push({ code: '2180', debit: 0, credit: payable, remittanceId: input[0].remittanceId });
  const dr = lines.reduce((s, l) => s + l.debit, 0);
  const cr = lines.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) throw new MoneyError('JOURNAL_UNBALANCED', `DR=${dr} CR=${cr}`, 400);
  return { ok: true, bank: Math.max(bank, 0), fees, applied, unapplied, payable, lines };
}

interface CodRemittanceJournalResult {
  posted: boolean;
  /** why nothing was posted: a normal skip or a flagged one the caller must report */
  skipped?: 'accounting_disabled' | 'no_new_lines' | 'zero_batch' | 'post_failed';
  /** true when lines are booked but NOT yet in the ledger and will be retried (`post_failed`) */
  postingPending: boolean;
  entryId?: string;
  entryNumber?: string;
  /** DR 1030 */
  bank: number;
  /** DR 5700 */
  fees: number;
  /** CR 1020 */
  applied: number;
  /** CR 2180: the courier is owed this much (a batch whose net is negative) */
  payable: number;
  /** CR 2170 */
  unapplied: number;
  /** the lines the entry carries */
  lineCount: number;
  /** suspected-duplicate lines among them: posted, but held for the merchant to review */
  heldForReview: number;
  /** set with `post_failed`: the error code, never the message (no row content in logs) */
  errorCode?: string;
}

const none = (
  skipped: NonNullable<CodRemittanceJournalResult['skipped']>,
  lineCount = 0,
  heldForReview = 0,
  errorCode?: string
): CodRemittanceJournalResult => ({
  posted: false,
  skipped,
  postingPending: skipped === 'post_failed',
  bank: 0,
  fees: 0,
  applied: 0,
  payable: 0,
  unapplied: 0,
  lineCount,
  heldForReview,
  ...(errorCode ? { errorCode } : {}),
});

/**
 * The moment this store's ledger started taking COD remittances: recorded the FIRST time a posting path sees accounting on
 * (`do_flags.cod_ledger_since`). There is no stored "accounting enabled at" timestamp anywhere (the setting is a bare flag,
 * default on), and the sale postings only check the flag at post time; this marker is the authoritative cutover for
 * remittance postings (Ruling PAYOUT-COD-5). A line created before it whose order has NO posted sale entry is REPORTED,
 * never posted (its order was paid while accounting was off or before this release: no debit exists to clear); one whose
 * order has a sale entry posts at any age. The import that first sees accounting on sets it to its own `now`, so its own
 * lines (created at `now`) are on the posting side.
 */
function ledgerSince(db: SyncSql, now: number): number {
  // Accounting was seen OFF since the last pass (`noteLedgerOff`): the cutover moves to this pass, so the off period's lines
  // are reported and its orders (no sale entry will ever exist) fall to 2170.
  if (flagGet(db, 'cod_ledger_off') === 1) {
    flagSet(db, 'cod_ledger_since', now);
    flagSet(db, 'cod_ledger_off', 0);
  } else {
    db.run(
      `INSERT INTO do_flags (name, value) VALUES ('cod_ledger_since', ?) ON CONFLICT (name) DO NOTHING`,
      [now]
    );
  }
  return db.all(`SELECT value FROM do_flags WHERE name = 'cod_ledger_since'`, [])[0]
    .value as number;
}
/** A pass that sees accounting OFF records it, so the next pass that sees it ON moves the cutover (Ruling PAYOUT-COD-5). */
const noteLedgerOff = (db: SyncSql) => flagSet(db, 'cod_ledger_off', 1);
const flagGet = (db: SyncSql, name: string): number | null => {
  const r = db.all('SELECT value FROM do_flags WHERE name = ?', [name])[0];
  return r ? (r.value as number) : null;
};
const flagSet = (db: SyncSql, name: string, value: number) =>
  db.run(
    `INSERT INTO do_flags (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
    [name, value]
  );

/**
 * What 1020 still holds open for one remittance line's order, from the LEDGER once the sale is posted: the order must be
 * paid by COD and live (a refunded / cancelled order's 1020 was already credited by its own entries), and the cap is the sum
 * of `debit - credit` on 1020 over the order's own entries (the sale, partial returns, refunds: ref_table `orders`) plus the
 * remittance credits already posted for its shipments. Before the sale is posted (the fan-out is async) the receivable the
 * sale will debit is used instead. Reversed entries net out (the mirror lines keep the references). `null` = apply nothing.
 */
function openCodReceivable(
  db: SyncSql,
  storeId: string,
  shipmentId: string,
  cod1020: string,
  settledNow: ReadonlySet<string>
): { orderId: string; open: number } | null {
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
  const pay = db.all(
    "SELECT provider, paid_at, created_at FROM payments WHERE order_id = ? AND status = 'completed' ORDER BY created_at LIMIT 1",
    [o.id]
  )[0];
  if (PROVIDER_TO_CASH_CODE[(pay?.provider as string | undefined) ?? 'cod'] !== '1020') return null;
  const own = db.all(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS s
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
      WHERE l.account_id = ?3 AND l.ref_table = 'orders' AND l.ref_id = ?2`,
    [storeId, o.id, cod1020]
  )[0].s as number;
  const remitted = db.all(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS s
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
       JOIN cod_remittances r ON r.id = l.ref_id AND r.store_id = ?1
       JOIN shipments s ON s.id = r.shipment_id AND s.store_id = ?1
      WHERE l.ref_table = 'cod_remittances' AND l.account_id = ?3 AND s.order_id = ?2`,
    [storeId, o.id, cod1020]
  )[0].s as number;
  // The sale entry is posted by the post-payment fan-out AFTER the payment (an order this very statement just paid has none
  // yet): until it exists the receivable the sale WILL debit to 1020 is `total - wallet_amount`; once it exists the ledger
  // is the truth (partial returns and refunds already credited it).
  // the sale that stands: the sale itself, or its correction when a part refund reversed it whole (`standingSale`)
  const standing = standingSale(db, storeId, o.id as string);
  const saleExists =
    standing &&
    db.all("SELECT 1 FROM journal_entries WHERE id = ? AND status = 'posted'", [standing.id])[0];
  // With no sale entry the receivable is assumed ONLY for an order THIS import just settled (the statement paid it now with
  // accounting on, so the fan-out will post its sale and debit 1020); any other order without a posted sale (paid while
  // accounting was off, or before the ledger) gets its cash credited to 2170, never to a 1020 that was never debited.
  const base = saleExists
    ? own
    : settledNow.has(o.id as string)
      ? (o.total as number) - ((o.wallet_amount as number) ?? 0) + own
      : 0;
  return { orderId: o.id as string, open: Math.max(base + remitted, 0) };
}

/**
 * Post the entry for these lines (one carrier). Call it inside the import's section, after every line (and S3-O7's order
 * settlement) is written. Never throws for a money fact: see the module comment.
 */
export function journalCodRemittanceImport(
  db: SyncSql,
  storeId: string,
  a: {
    carrier: string;
    lines: readonly BookedCodLine[];
    now?: number;
    keyPrefix?: string;
    /** orders the calling import just settled (S3-O7): the only ones whose not-yet-posted sale may be assumed */
    settledOrderIds?: readonly string[];
  }
): CodRemittanceJournalResult {
  const now = a.now ?? Date.now();
  const lines = a.lines;
  if (lines.length === 0) return none('no_new_lines');
  // HELD FOR REVIEW (register row 3299): a courier line the merchant must look at. THE RULE: a line is held when it is a suspected
  // duplicate, OR any part of its gross could not be matched to an order's open 1020 balance and went to 2170 Unapplied
  // Settlement (unmatched tracking, a cancelled / refunded / already-paid order, a sale that never reached the ledger, or a
  // remittance bigger than the open receivable). Until the plan below is known only the suspected duplicates can be counted
  // (accounting off, or the posting failed before a plan existed).
  let held = lines.filter(l => l.suspectedDuplicate).length;
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    storeId,
  ])[0];
  if (!cfg || !cfg.accounting_enabled) {
    noteLedgerOff(db);
    return none('accounting_disabled', lines.length, held);
  }
  try {
    const cod1020 = healableAccountId(db, storeId, '1020', now);
    ledgerSince(db, now); // records / moves the cutover (reporting and the postable rule of the re-post)
    const settledNow = new Set(a.settledOrderIds ?? []);
    const openLeft = new Map<string, number>();
    const planLines = lines.map(l => {
      let applied = 0;
      const rec = l.shipmentId
        ? openCodReceivable(db, storeId, l.shipmentId, cod1020, settledNow)
        : null;
      if (rec) {
        const room = openLeft.get(rec.orderId) ?? rec.open;
        applied = Math.min(l.gross, Math.max(room, 0));
        openLeft.set(rec.orderId, room - applied);
      }
      return { remittanceId: l.remittanceId, gross: l.gross, fee: l.fee, net: l.net, applied };
    });
    held = lines.filter((l, i) => l.suspectedDuplicate || planLines[i].applied < l.gross).length;
    const plan = buildCodRemittanceEntry(planLines);
    if (!plan.ok)
      return none(plan.reason === 'no_lines' ? 'no_new_lines' : plan.reason, lines.length, held);

    const ids = {
      '2180': plan.payable > 0 ? healableAccountId(db, storeId, '2180', now) : '',
      '1030': healableAccountId(db, storeId, '1030', now),
      '5700': healableAccountId(db, storeId, '5700', now),
      '1020': cod1020,
      '2170': healableAccountId(db, storeId, '2170', now),
    };
    const memo: Record<string, string> = {
      '1030': `COD remittance (${a.carrier}) paid to bank`,
      '5700': `Courier fee (${a.carrier})`,
      '1020': `COD cash remitted by ${a.carrier}`,
      '2170': `Remitted by ${a.carrier}, no open COD receivable to clear yet`,
      '2180': `Owed to ${a.carrier}: its fees exceed what it collected in this statement`,
    };
    const jl: JournalLine[] = plan.lines.map(l => ({
      accountId: ids[l.code],
      debit: l.debit,
      credit: l.credit,
      lineMemo: memo[l.code],
      ...(l.remittanceId ? { refTable: 'cod_remittances', refId: l.remittanceId } : {}),
    }));
    const r = postEntry(db, {
      storeId,
      source: 'cod_remittance',
      sourceId: `${a.keyPrefix ?? 'cod_import'}:${lines[0].remittanceId}`,
      memo: `COD remittance — ${a.carrier} (${lines.length} lines)`,
      memoAr: `تحصيل الدفع عند الاستلام — ${a.carrier} (${lines.length} سطر)`,
      postedAt: Math.max(...lines.map(l => l.remittedAt)),
      lines: jl,
      now,
    });
    return {
      posted: r.created,
      postingPending: false,
      entryId: r.entry.id,
      entryNumber: r.entry.entryNumber,
      bank: plan.bank,
      fees: plan.fees,
      applied: plan.applied,
      payable: plan.payable,
      unapplied: plan.unapplied,
      lineCount: lines.length,
      heldForReview: held,
    };
  } catch (e) {
    return none('post_failed', lines.length, held, e instanceof MoneyError ? e.code : 'UNKNOWN');
  }
}

/**
 * Open 2180 balance per carrier (credit minus debit over lines that reference a remittance line of that carrier). The slice
 * does NOT clear it automatically: a statement shows a deduction only as a negative line inside its own batch (already
 * netted), so a cross-batch deduction cannot be recognised from the fixtures; it stays open and visible (PAYOUT-COD-4).
 */
function openCourierPayable(
  db: SyncSql,
  storeId: string
): Array<{ carrier: string; amount: number }> {
  return db
    .all(
      `SELECT r.carrier AS carrier, SUM(l.credit - l.debit) AS amount
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
         JOIN accounts a ON a.id = l.account_id AND a.store_id = ?1 AND a.code = '2180'
         JOIN cod_remittances r ON r.id = l.ref_id AND r.store_id = ?1
        WHERE l.ref_table = 'cod_remittances'
        GROUP BY r.carrier HAVING SUM(l.credit - l.debit) > 0 ORDER BY r.carrier`,
      [storeId]
    )
    .map(x => ({ carrier: x.carrier as string, amount: x.amount as number }));
}

/** Most pending remittance lines one re-post reads (bounded; the next run takes the rest). */
const REPOST_LIMIT = 500;

interface CodRepostResult {
  /** entries posted */
  entries: number;
  /** remittance lines they carry */
  lines: number;
  /** lines still pending afterwards (a persistent failure), for the alert */
  stillPending: number;
  /** the skip reasons that were hit, for the alert */
  skipped: Array<NonNullable<CodRemittanceJournalResult['skipped']>>;
  /** what the store owes each courier on 2180 right now (open balances only) */
  courierPayable: Array<{ carrier: string; amount: number }>;
  /** carriers whose open 2180 balance CHANGED since it was last reported (the nightly alert fires on these only) */
  courierPayableChanged: Array<{ carrier: string; amount: number }>;
  /** lines created BEFORE the store's ledger started taking COD remittances: reported, never posted (PAYOUT-COD-5) */
  beforeCutover: Array<{ carrier: string; lines: number; gross: number; fee: number }>;
  /** true when `beforeCutover` differs from what was last reported (alert once per change) */
  beforeCutoverChanged: boolean;
}

/**
 * Re-post the remittance lines no ledger line references (a posting that failed): per carrier, one entry keyed
 * `cod_repost:<first line id>`, so a retry of the same set posts once. Only lines created at or after the store's ledger
 * cutover (`ledgerSince`); older ones are reported in `beforeCutover`. Lines at or below `beforeRowid` only (the current
 * import's own lines, inserted after it, are not retried in the section that just failed them). Bounded to 500 lines per run and fair: the scan
 * resumes after the last line of the previous full batch (`do_flags.cod_repost_cursor`) and wraps, so a persistent failure
 * at the head never starves the lines behind it. Store-scoped, idempotent: a line a ledger line already references is never
 * picked; a line with no money (gross 0 and fee 0) is never pending. Does nothing when the store's accounting is off.
 */
export function repostCodRemittances(
  db: SyncSql,
  storeId: string,
  a: { beforeRowid?: number; now?: number } = {}
): CodRepostResult {
  const out: CodRepostResult = {
    entries: 0,
    lines: 0,
    stillPending: 0,
    skipped: [],
    courierPayable: [],
    courierPayableChanged: [],
    beforeCutover: [],
    beforeCutoverChanged: false,
  };
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    storeId,
  ])[0];
  if (!cfg || !cfg.accounting_enabled) {
    noteLedgerOff(db);
    return out;
  }
  const now = a.now ?? Date.now();
  const since = ledgerSince(db, now);
  // the calling import's own lines are excluded BY ROW, not by time: two imports in one millisecond must not skip a line
  const maxRid = a.beforeRowid ?? Number.MAX_SAFE_INTEGER;
  // a line whose order has a posted sale entry is postable at any age (the ledger-based 1020 cap is exact for it)
  const hasSale = `EXISTS (SELECT 1 FROM shipments sh JOIN journal_entries je ON je.store_id = ?1 AND je.source = 'order' AND je.status = 'posted'
                           AND je.source_id IN (sh.order_id, sh.order_id || ':correction') WHERE sh.id = r.shipment_id AND sh.store_id = ?1)`;
  const unposted = `r.store_id = ?1 AND (r.gross_amount > 0 OR r.fee_amount > 0) AND r.source NOT LIKE '%:undone'
        AND NOT EXISTS (SELECT 1 FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
                         WHERE l.ref_table = 'cod_remittances' AND l.ref_id = r.id)`;
  const cols = `r.rowid AS rid, r.id, r.carrier, r.shipment_id, r.gross_amount, r.fee_amount, r.net_amount, r.remitted_at, r.source`;

  // pre-cutover lines: reported, never posted
  out.beforeCutover = db
    .all(
      `SELECT r.carrier AS carrier, COUNT(*) AS n, SUM(r.gross_amount) AS g, SUM(r.fee_amount) AS f
         FROM cod_remittances r WHERE ${unposted} AND r.created_at < ?2 AND NOT ${hasSale} GROUP BY r.carrier ORDER BY r.carrier`,
      [storeId, since]
    )
    .map(x => ({
      carrier: x.carrier as string,
      lines: x.n as number,
      gross: x.g as number,
      fee: x.f as number,
    }));
  const cutKey = out.beforeCutover
    .map(c => `${c.carrier}:${c.lines}:${c.gross}:${c.fee}`)
    .join('|');
  const cutHash = [...cutKey].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 2147483647, 7);
  const cutLast = flagGet(db, 'cod_precutover_reported');
  if (out.beforeCutover.length > 0 && cutLast !== cutHash) {
    out.beforeCutoverChanged = true;
    flagSet(db, 'cod_precutover_reported', cutHash);
  } else if (out.beforeCutover.length === 0 && cutLast !== null && cutLast !== 0) {
    flagSet(db, 'cod_precutover_reported', 0);
  }

  // fair, bounded scan of the postable pending lines
  const cursor = flagGet(db, 'cod_repost_cursor') ?? 0;
  let rows = db.all(
    `SELECT ${cols} FROM cod_remittances r WHERE ${unposted} AND (r.created_at >= ?2 OR ${hasSale}) AND r.rowid <= ?3 AND r.rowid > ?4
      ORDER BY r.rowid LIMIT ${REPOST_LIMIT}`,
    [storeId, since, maxRid, cursor]
  );
  const full = rows.length === REPOST_LIMIT;
  const lastRid = full ? (rows[rows.length - 1].rid as number) : 0;
  if (!full)
    rows = rows.concat(
      db.all(
        `SELECT ${cols} FROM cod_remittances r WHERE ${unposted} AND (r.created_at >= ?2 OR ${hasSale}) AND r.rowid <= ?3 AND r.rowid <= ?4
          ORDER BY r.rowid LIMIT ${REPOST_LIMIT - rows.length}`,
        [storeId, since, maxRid, cursor]
      )
    );
  flagSet(db, 'cod_repost_cursor', lastRid);
  const byCarrier = new Map<string, BookedCodLine[]>();
  for (const r of rows) {
    const list = byCarrier.get(r.carrier as string) ?? [];
    list.push({
      remittanceId: r.id as string,
      shipmentId: (r.shipment_id as string | null) ?? null,
      gross: r.gross_amount as number,
      fee: r.fee_amount as number,
      net: r.net_amount as number,
      remittedAt: r.remitted_at as number,
      suspectedDuplicate: (r.source as string).endsWith(':suspected_duplicate'),
    });
    byCarrier.set(r.carrier as string, list);
  }
  for (const [carrier, lines] of byCarrier) {
    const res = journalCodRemittanceImport(db, storeId, {
      carrier,
      lines,
      now: a.now,
      keyPrefix: 'cod_repost',
    });
    if (res.posted) {
      out.entries++;
      out.lines += lines.length;
    } else if (res.skipped) {
      out.stillPending += lines.length;
      out.skipped.push(res.skipped);
    }
  }
  out.courierPayable = openCourierPayable(db, storeId);
  // report a courier balance when it CHANGED since last reported (never every night); a cleared balance resets the memory
  for (const c of out.courierPayable) {
    const key = `cod_payable_reported:${c.carrier}`;
    if (flagGet(db, key) !== c.amount) {
      out.courierPayableChanged.push(c);
      flagSet(db, key, c.amount);
    }
  }
  for (const r of db.all(
    `SELECT name FROM do_flags WHERE name LIKE 'cod_payable_reported:%'`,
    []
  )) {
    const carrier = (r.name as string).slice('cod_payable_reported:'.length);
    if (!out.courierPayable.some(c => c.carrier === carrier))
      db.run('DELETE FROM do_flags WHERE name = ?', [r.name]);
  }
  return out;
}
