import { MoneyError, type SyncSql } from './sync-sql';
import {
  healableAccountId,
  postEntry,
  PROVIDER_TO_CASH_CODE,
  reverseEntry,
  type JournalLine,
} from './ledger';

/**
 * Card-company payouts on the StoreDO (register row 629, plan docs/plans/2026-11-14-gateway-payout-postings.md, journal shape A).
 *
 * A card company collects the shoppers' money and pays the merchant later, in one deposit, minus its fees and minus refunds.
 * Importing its settlement file RECORDS that deposit; it moves no money. One balanced entry per payout (source
 * `gateway_payout`, sourceId `payout:<payout id>`):
 *
 *     DR 1030 Bank Main               the net deposit
 *     DR 5810 Payment Gateway Fees    the fees (a credit when the company gave more back than it took)
 *     CR card clearing (1010/1000)    sales of this file that the books hold open for their order
 *     DR card clearing (1010/1000)    refunds of this file that the books already took off the order's sale
 *     CR / DR 2170 Unapplied          everything else, one line per payout line, for a person to look at
 *
 * Rules (house rule M13: an external money fact is recorded, clamped and reported, never refused):
 *   - THE CAPS ARE PER ORDER, FROM THE LEDGER. `G` = what the order's first sale entry debited to the clearing account, also
 *     when that entry was reversed later. Sales may clear at most G over all payouts and all payments of the order (two paid
 *     links on one order received twice the money but the sale was booked once). Refunds may clear at most what the order's
 *     own entries took off the clearing account (`G - its net balance there`): `payments.refunded_amount` is not used, it also
 *     counts refunds paid in cash, which the card company does not owe back.
 *   - only lines of POSTED payouts use up a cap; held and undone ones do not.
 *   - a payout with a line that cannot be read, another currency, a total that disagrees with the deposit the file states, a
 *     date in the future, or a deposit that looks booked already (typed by hand, or imported under another reference) is HELD:
 *     every line is saved with its reason and nothing is posted, because a part entry would give a wrong bank figure.
 *   - the same payout with the same content changes nothing (a held one is tried again); with other content it is refused.
 *   - undo mirrors the entry, keeps the rows and frees the reference.
 * Amounts are integer piastres; every read and write is store-scoped.
 */
type Args = Record<string, unknown>;
type Row = Record<string, unknown>;

const INT4_MAX = 2147483647;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A deposit typed by hand (finance/payouts) counts as "maybe the same" within this many days of the payout date. */
const MANUAL_WINDOW_MS = 10 * DAY_MS;

const fail = (
  code: string,
  message: string,
  status = 400,
  meta?: Record<string, unknown>
): never => {
  throw new MoneyError(code, message, status, meta);
};
const str = (v: unknown, what: string, max = 128): string =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : fail('BAD_ARGS', what);
const optStr = (v: unknown, what: string, max = 128): string | null =>
  v === undefined || v === null || v === ''
    ? null
    : typeof v === 'string' && v.length <= max
      ? v
      : fail('BAD_ARGS', what);
const optInt = (v: unknown, what: string): number | null =>
  v === undefined || v === null
    ? null
    : typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= INT4_MAX
      ? v
      : fail('BAD_ARGS', what);
const ms = (v: unknown, what: string): number => {
  if (v instanceof Date && Number.isFinite(v.getTime())) return v.getTime();
  return typeof v === 'number' && Number.isFinite(v) ? v : fail('BAD_ARGS', what);
};

// pq-allow(unused-export): test seam, imported by packages/repo/test/do-gateway-payout-shape.test.ts
export const GATEWAY_LINE_KINDS = [
  'sale',
  'refund',
  'chargeback',
  'fee',
  'adjustment',
  'carry_over',
  'unknown',
  'unreadable',
] as const;
type GatewayLineKind = (typeof GATEWAY_LINE_KINDS)[number];

type GatewayHoldReason =
  | 'unreadable_line'
  | 'wrong_currency'
  | 'total_mismatch'
  | 'future_date'
  | 'possible_manual_entry'
  | 'possible_duplicate'
  | 'accounting_disabled'
  | 'post_failed';

// ---------------------------------------------------------------------------------------------------------------------
// The pure shape
// ---------------------------------------------------------------------------------------------------------------------

// pq-allow(unused-export): test seam, imported by packages/repo/test/do-gateway-payout-shape.test.ts
export interface GatewayEntryLine {
  lineId: string;
  kind: GatewayLineKind;
  /** signed: a refund is negative */
  gross: number;
  /** what the company kept (negative: gave back) */
  fee: number;
  /** the part of |gross| that clears the clearing account; clamped to [0, |gross|] here too */
  applied: number;
}

interface GatewayEntryPlan {
  /** the deposit, signed; below zero the company is owed and the bank gets no line */
  net: number;
  fees: number;
  salesApplied: number;
  refundsApplied: number;
  /** CR 2170 over the payout lines (money received that no booked sale explains) */
  unappliedCredit: number;
  /** DR 2170 over the payout lines (money taken that no booked refund explains); a carried-over shortfall is not in it */
  unappliedDebit: number;
  /** CR 2170 for a payout below zero */
  shortfall: number;
  lines: Array<{
    account: 'bank' | 'fees' | 'clearing' | 'unapplied';
    debit: number;
    credit: number;
    memo: string;
    /** the payout line behind it; absent = the payout as a whole */
    lineId?: string;
  }>;
}

/** Shape A with no database. DR = CR is asserted; zero amounts give no line; an all-zero payout gives no lines at all. */
// pq-allow(unused-export): test seam, imported by packages/repo/test/do-gateway-payout-shape.test.ts
export function buildGatewayPayoutEntry(input: readonly GatewayEntryLine[]): GatewayEntryPlan {
  let net = 0;
  let fees = 0;
  let salesApplied = 0;
  let refundsApplied = 0;
  let unappliedCredit = 0;
  let unappliedDebit = 0;
  const parked: GatewayEntryPlan['lines'] = [];
  for (const l of input) {
    for (const n of [l.gross, l.fee, l.applied])
      if (!Number.isSafeInteger(n)) throw new MoneyError('JOURNAL_BAD_AMOUNT', 'piastres', 400);
    net += l.gross - l.fee;
    // a fee-only row may carry its amount in either column
    if (l.kind === 'fee') {
      fees += l.fee - l.gross;
      continue;
    }
    fees += l.fee;
    const clears =
      (l.kind === 'sale' && l.gross > 0) ||
      ((l.kind === 'refund' || l.kind === 'chargeback') && l.gross < 0);
    const applied = clears ? Math.min(Math.max(l.applied, 0), Math.abs(l.gross)) : 0;
    if (l.gross > 0) salesApplied += applied;
    else refundsApplied += applied;
    const rest = l.gross > 0 ? l.gross - applied : l.gross + applied;
    if (rest > 0) {
      unappliedCredit += rest;
      parked.push({
        account: 'unapplied',
        debit: 0,
        credit: rest,
        memo: 'Card payout: received, no open sale to clear',
        lineId: l.lineId,
      });
    } else if (rest < 0) {
      if (l.kind !== 'carry_over') unappliedDebit += -rest;
      parked.push({
        account: 'unapplied',
        debit: -rest,
        credit: 0,
        memo:
          l.kind === 'carry_over'
            ? 'Card payout: shortfall of an earlier payout'
            : 'Card payout: taken by the card company, no booked refund',
        lineId: l.lineId,
      });
    }
  }
  const shortfall = net < 0 ? -net : 0;
  const lines: GatewayEntryPlan['lines'] = [];
  const add = (
    account: 'bank' | 'fees' | 'clearing' | 'unapplied',
    debit: number,
    credit: number,
    memo: string
  ) => {
    if (debit > 0 || credit > 0) lines.push({ account, debit, credit, memo });
  };
  add('bank', Math.max(net, 0), 0, 'Card payout received');
  add('fees', Math.max(fees, 0), Math.max(-fees, 0), 'Card company fees');
  add('clearing', 0, salesApplied, 'Card sales settled');
  add('clearing', refundsApplied, 0, 'Card refunds settled');
  lines.push(...parked);
  add('unapplied', 0, shortfall, 'Card payout below zero: owed to the card company');
  const dr = lines.reduce((s, l) => s + l.debit, 0);
  const cr = lines.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) throw new MoneyError('JOURNAL_UNBALANCED', `DR=${dr} CR=${cr}`, 400);
  return {
    net,
    fees,
    salesApplied,
    refundsApplied,
    unappliedCredit,
    unappliedDebit,
    shortfall,
    lines,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Matching and caps
// ---------------------------------------------------------------------------------------------------------------------

interface InLine {
  id: string;
  lineNo: number;
  kind: GatewayLineKind;
  transactionRef: string | null;
  orderRef: string | null;
  gross: number | null;
  fee: number | null;
  net: number | null;
  problem: string | null;
}

interface MatchedLine extends InLine {
  paymentId: string | null;
  orderId: string | null;
  applied: number;
  reviewReason: string | null;
}

interface PaymentHit {
  id: string;
  orderId: string;
  amount: number;
  status: string;
}

/** A payment that was really taken (a disputed one too); anything else (pending, failed, cancelled) has nothing to settle. */
const TAKEN = new Set(['completed', 'partially_refunded', 'refunded', 'disputed']);

/** Payments of this store and company, by the reference the file carries. */
function paymentFinder(db: SyncSql, storeId: string, provider: string) {
  const cache = new Map<string, PaymentHit[]>();
  let byRefund: Map<string, PaymentHit[]> | null = null;
  const hit = (r: Row): PaymentHit => ({
    id: r.id as string,
    orderId: r.order_id as string,
    amount: r.amount as number,
    status: r.status as string,
  });
  const byTransaction = (ref: string): PaymentHit[] => {
    const have = cache.get(ref);
    if (have) return have;
    const found = db
      .all(
        `SELECT p.id, p.order_id, p.amount, p.status FROM payments p JOIN orders o ON o.id = p.order_id AND o.store_id = ?1
          WHERE p.transaction_id = ?2 AND p.provider = ?3 LIMIT 3`,
        [storeId, ref, provider]
      )
      .map(hit);
    cache.set(ref, found);
    return found;
  };
  // `refund_id` has no index: read once, and only when a refund line cannot be found by its order reference
  const byRefundId = (ref: string): PaymentHit[] => {
    if (!byRefund) {
      byRefund = new Map();
      for (const r of db.all(
        `SELECT p.id, p.order_id, p.amount, p.status, p.refund_id FROM payments p JOIN orders o ON o.id = p.order_id AND o.store_id = ?1
          WHERE p.provider = ?2 AND p.refund_id IS NOT NULL`,
        [storeId, provider]
      )) {
        const k = r.refund_id as string;
        byRefund.set(k, [...(byRefund.get(k) ?? []), hit(r)]);
      }
    }
    return byRefund.get(ref) ?? [];
  };
  /**
   * For Kashier `payments.transaction_id` holds OUR merchant order id (kashier.provider.ts), so the file's order column is the
   * key and the company's own transaction id only the second one. More than one payment = no match, never the first hit.
   */
  return (l: InLine): PaymentHit[] => {
    for (const ref of [l.orderRef, l.transactionRef]) {
      const found = ref ? byTransaction(ref) : [];
      if (found.length) return found;
    }
    return l.kind !== 'sale' && l.transactionRef ? byRefundId(l.transactionRef) : [];
  };
}

/** What one order still lets this import clear, read once per order and then counted down line by line. */
function roomReader(db: SyncSql, storeId: string, clearingCode: string) {
  const orders = new Map<string, { booked: number; sale: number; refund: number }>();
  const payments = new Map<string, number>();
  const settled = (column: 'order_id' | 'payment_id', id: string, kinds: string): number =>
    Number(
      db.all(
        `SELECT COALESCE(SUM(l.applied_amount), 0) AS s FROM gateway_payout_lines l
           JOIN gateway_payouts p ON p.id = l.payout_id AND p.store_id = ?1 AND p.status = 'posted'
          WHERE l.store_id = ?1 AND l.cancelled_at IS NULL AND l.${column} = ?2 AND l.kind IN (${kinds})`,
        [storeId, id]
      )[0]?.s ?? 0
    );
  return {
    order(orderId: string) {
      const have = orders.get(orderId);
      if (have) return have;
      const sum = (where: string, params: unknown[]): Row =>
        db.all(
          `SELECT COALESCE(SUM(l.debit), 0) AS d, COALESCE(SUM(l.credit), 0) AS c
             FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
             JOIN accounts a ON a.id = l.account_id AND a.store_id = ?1 AND a.code = ?2
            WHERE e.store_id = ?1 AND e.source = 'order' AND ${where}`,
          [storeId, clearingCode, ...params]
        )[0];
      // G: the FIRST sale entry, whatever its status now (a part refund may have replaced it with a corrected one)
      const booked = Number(sum('e.source_id = ?3', [orderId]).d);
      const own = sum('(e.source_id = ?3 OR substr(e.source_id, 1, length(?4)) = ?4)', [
        orderId,
        `${orderId}:`,
      ]);
      const takenOff = booked - (Number(own.d) - Number(own.c));
      const room = {
        booked,
        sale: Math.max(booked - settled('order_id', orderId, "'sale'"), 0),
        refund: Math.max(takenOff - settled('order_id', orderId, "'refund', 'chargeback'"), 0),
      };
      orders.set(orderId, room);
      return room;
    },
    payment(p: PaymentHit): number {
      const have = payments.get(p.id);
      if (have !== undefined) return have;
      const left = Math.max(p.amount - settled('payment_id', p.id, "'sale'"), 0);
      payments.set(p.id, left);
      return left;
    },
    usePayment(id: string, n: number) {
      payments.set(id, (payments.get(id) ?? 0) - n);
    },
  };
}

function matchLines(
  db: SyncSql,
  storeId: string,
  provider: string,
  lines: readonly InLine[]
): MatchedLine[] {
  const find = paymentFinder(db, storeId, provider);
  const rooms = roomReader(db, storeId, PROVIDER_TO_CASH_CODE[provider] ?? '1000');
  return lines.map(l => {
    const none = { ...l, paymentId: null, orderId: null, applied: 0 };
    if (l.problem || l.gross === null) return { ...none, reviewReason: l.problem ?? 'unreadable' };
    if (l.kind === 'fee' || l.kind === 'carry_over') return { ...none, reviewReason: null };
    if (l.kind === 'adjustment' || l.kind === 'unknown')
      return { ...none, reviewReason: l.kind === 'unknown' ? 'unknown_kind' : 'adjustment' };
    const isSale = l.kind === 'sale';
    if (l.gross === 0) return { ...none, reviewReason: null };
    if (isSale !== l.gross > 0) return { ...none, reviewReason: 'unexpected_sign' };
    const hits = find(l);
    if (hits.length === 0) return { ...none, reviewReason: 'payment_not_found' };
    if (hits.length > 1) return { ...none, reviewReason: 'more_than_one_payment' };
    const p = hits[0];
    const matched = { ...l, paymentId: p.id, orderId: p.orderId };
    if (!TAKEN.has(p.status)) return { ...matched, applied: 0, reviewReason: 'payment_not_taken' };
    const want = Math.abs(l.gross);
    const room = rooms.order(p.orderId);
    let applied: number;
    if (isSale) {
      applied = Math.min(want, room.sale, rooms.payment(p));
      room.sale -= applied;
      rooms.usePayment(p.id, applied);
    } else {
      applied = Math.min(want, room.refund);
      room.refund -= applied;
    }
    const reviewReason =
      applied === want
        ? null
        : room.booked === 0
          ? 'sale_not_in_books'
          : isSale
            ? 'more_than_the_open_sale'
            : l.kind === 'chargeback'
              ? 'chargeback_not_in_books'
              : 'refund_not_in_books';
    return { ...matched, applied, reviewReason };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------------------------------

interface GatewayPayoutImportResult {
  /** `posted` now · `held` = saved, not in the ledger · `unchanged` = already posted · `conflict` = same payout, other content */
  outcome: 'posted' | 'held' | 'unchanged' | 'conflict';
  payoutId: string;
  payoutRef: string;
  holdReason: GatewayHoldReason | null;
  /** with `post_failed`: the error code, never the message */
  errorCode?: string;
  entryId: string | null;
  entryNumber: string | null;
  net: number;
  fees: number;
  salesApplied: number;
  refundsApplied: number;
  unappliedCredit: number;
  unappliedDebit: number;
  shortfall: number;
  lineCount: number;
  /** lines a person must look at */
  reviewCount: number;
}

function readLines(v: unknown): InLine[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 5000) return fail('BAD_ARGS', 'lines');
  const seen = new Set<number>();
  return v.map((raw): InLine => {
    const r = (raw && typeof raw === 'object' ? raw : fail('BAD_ARGS', 'lines')) as Args;
    const lineNo = optInt(r.lineNo, 'lineNo');
    if (lineNo === null || lineNo < 1 || seen.has(lineNo)) return fail('BAD_ARGS', 'lineNo');
    seen.add(lineNo);
    const kind = r.kind as GatewayLineKind;
    if (!GATEWAY_LINE_KINDS.includes(kind)) return fail('BAD_ARGS', 'kind');
    const gross = optInt(r.gross, 'gross');
    const fee = optInt(r.fee, 'fee');
    const net = optInt(r.net, 'net');
    const whole = gross !== null && fee !== null && net !== null;
    // a readable row must add up; one that does not is the reader's job to mark, with what it could read
    if (kind !== 'unreadable' && (!whole || net !== (gross as number) - (fee as number)))
      return fail('BAD_ARGS', 'net must equal gross - fee');
    return {
      id: crypto.randomUUID(),
      lineNo,
      kind,
      transactionRef: optStr(r.transactionRef, 'transactionRef'),
      orderRef: optStr(r.orderRef, 'orderRef'),
      gross,
      fee,
      net,
      problem: kind === 'unreadable' ? (optStr(r.problem, 'problem', 64) ?? 'unreadable') : null,
    };
  });
}

/** A standing hand-typed payout (POST finance/payouts) of exactly this deposit around this date. */
const manualTwin = (db: SyncSql, storeId: string, net: number, date: number): boolean =>
  net > 0 &&
  db.all(
    `SELECT 1 FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.store_id = ?1 AND e.source = 'manual' AND e.status = 'posted' AND substr(e.memo, 1, 6) = 'Payout'
        AND e.posted_at BETWEEN ?2 AND ?3 AND l.debit = ?4 LIMIT 1`,
    [storeId, date - MANUAL_WINDOW_MS, date + MANUAL_WINDOW_MS, net]
  ).length > 0;

/**
 * The same deposit already posted under another reference (first a file without references, later one with them). Not only on the
 * same day: one file may date by row and the next by the day of the deposit.
 */
const otherKeyTwin = (
  db: SyncSql,
  storeId: string,
  p: { provider: string; payoutRef: string; payoutDate: number; net: number }
): boolean =>
  p.net !== 0 &&
  db.all(
    `SELECT 1 FROM gateway_payouts WHERE store_id = ? AND provider = ? AND status = 'posted' AND payout_date BETWEEN ? AND ?
        AND net_amount = ? AND payout_key <> ? LIMIT 1`,
    [
      storeId,
      p.provider,
      p.payoutDate - MANUAL_WINDOW_MS,
      p.payoutDate + MANUAL_WINDOW_MS,
      p.net,
      p.payoutRef,
    ]
  ).length > 0;

/** The two questions a merchant can answer with "this is another deposit". Each answer releases its own question only. */
const CONFIRMABLE: readonly unknown[] = ['possible_manual_entry', 'possible_duplicate'];
function readConfirmed(v: unknown): ReadonlySet<unknown> {
  if (v === undefined || v === null) return new Set();
  if (!Array.isArray(v) || v.some(r => !CONFIRMABLE.includes(r)))
    return fail('BAD_ARGS', 'confirmSeparate');
  return new Set(v);
}

/** The other direction of `manualTwin`: a posted import of exactly this deposit, asked before one is typed by hand. */
function gatewayPayoutTwin(
  db: SyncSql,
  storeId: string,
  a: Args
): { payoutId: string; payoutRef: string } | null {
  const net = optInt(a.net, 'net');
  const date = ms(a.date, 'date');
  if (net === null || net <= 0) return null;
  const r = db.all(
    `SELECT id, payout_ref FROM gateway_payouts WHERE store_id = ? AND status = 'posted' AND net_amount = ?
        AND payout_date BETWEEN ? AND ? LIMIT 1`,
    [storeId, net, date - MANUAL_WINDOW_MS, date + MANUAL_WINDOW_MS]
  )[0];
  return r ? { payoutId: r.id as string, payoutRef: r.payout_ref as string } : null;
}

function importGatewayPayout(db: SyncSql, storeId: string, a: Args): GatewayPayoutImportResult {
  const provider = str(a.provider, 'provider', 32);
  if (!(provider in PROVIDER_TO_CASH_CODE) || provider === 'cod') fail('BAD_ARGS', 'provider');
  const payoutRef = str(a.payoutRef, 'payoutRef');
  const payoutDate = ms(a.payoutDate, 'payoutDate');
  const currency = str(a.currency, 'currency', 8);
  const contentHash = str(a.contentHash, 'contentHash');
  const format = str(a.format, 'format', 64);
  const formatVerified = a.formatVerified === true;
  const reportedNet = optInt(a.reportedNet, 'reportedNet');
  const userId = optStr(a.userId, 'userId');
  const confirmed = readConfirmed(a.confirmSeparate);
  const lines = readLines(a.lines);
  const now = Date.now();
  return db.transactionSync(() => {
    const have = db.all(
      `SELECT id, status, hold_reason, cells_hash, journal_entry_id, net_amount, fee_amount, line_count
         FROM gateway_payouts WHERE store_id = ? AND provider = ? AND payout_key = ?`,
      [storeId, provider, payoutRef]
    )[0];
    const same = have && have.cells_hash === contentHash;
    if (have && (!same || have.status === 'posted'))
      return {
        outcome: same ? ('unchanged' as const) : ('conflict' as const),
        payoutId: have.id as string,
        payoutRef,
        holdReason: (have.hold_reason as GatewayHoldReason | null) ?? null,
        entryId: (have.journal_entry_id as string | null) ?? null,
        entryNumber: null,
        net: have.net_amount as number,
        fees: have.fee_amount as number,
        salesApplied: 0,
        refundsApplied: 0,
        unappliedCredit: 0,
        unappliedDebit: 0,
        shortfall: 0,
        lineCount: have.line_count as number,
        reviewCount: 0,
      };

    const payoutId = have ? (have.id as string) : crypto.randomUUID();
    const total = (k: 'gross' | 'fee' | 'net') => lines.reduce((s, l) => s + (l[k] ?? 0), 0);
    const net = total('net');
    const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
      storeId,
    ])[0];
    let hold: GatewayHoldReason | null = lines.some(l => l.kind === 'unreadable')
      ? 'unreadable_line'
      : currency !== 'EGP'
        ? 'wrong_currency'
        : reportedNet !== null && reportedNet !== net
          ? 'total_mismatch'
          : payoutDate > now + DAY_MS
            ? 'future_date'
            : !cfg || !cfg.accounting_enabled
              ? 'accounting_disabled'
              : !confirmed.has('possible_manual_entry') && manualTwin(db, storeId, net, payoutDate)
                ? 'possible_manual_entry'
                : !confirmed.has('possible_duplicate') &&
                    otherKeyTwin(db, storeId, { provider, payoutRef, payoutDate, net })
                  ? 'possible_duplicate'
                  : null;

    let matched = matchLines(db, storeId, provider, lines);
    // A held payout read again keeps its line rows. A row is found by what the line says, not by its number: a line that left the
    // file must not be overwritten by the one that moved into its place. The entry points at the ids of the rows that stay.
    const lineKey = (l: unknown[]): string => JSON.stringify(l);
    const stored = new Map<string, string[]>();
    if (have)
      for (const r of db.all(
        `SELECT id, kind, transaction_ref, order_ref, gross_amount, fee_amount, net_amount FROM gateway_payout_lines
          WHERE payout_id = ? AND store_id = ? AND cancelled_at IS NULL ORDER BY line_no`,
        [payoutId, storeId]
      )) {
        const key = lineKey([
          r.kind,
          r.transaction_ref,
          r.order_ref,
          r.gross_amount,
          r.fee_amount,
          r.net_amount,
        ]);
        stored.set(key, [...(stored.get(key) ?? []), r.id as string]);
      }
    matched = matched.map(l => ({
      ...l,
      id:
        stored
          .get(lineKey([l.kind, l.transactionRef, l.orderRef, l.gross, l.fee, l.net]))
          ?.shift() ?? l.id,
    }));
    /** stored rows that no line of this file claimed */
    const gone = [...stored.values()].flat();
    let plan: GatewayEntryPlan | null = null;
    let entry: { id: string; entryNumber: string } | null = null;
    let errorCode: string | undefined;
    if (!hold)
      try {
        const p = buildGatewayPayoutEntry(
          matched.map(l => ({
            lineId: l.id,
            kind: l.kind,
            gross: l.gross as number,
            fee: l.fee as number,
            applied: l.applied,
          }))
        );
        if (p.lines.length > 0)
          entry = postPlan(db, storeId, {
            provider,
            payoutId,
            payoutRef,
            payoutDate,
            now,
            plan: p,
          });
        plan = p;
      } catch (e) {
        // the payout stays recorded and the next import of the same file tries again
        hold = 'post_failed';
        errorCode = e instanceof MoneyError ? e.code : 'UNKNOWN';
      }
    // a held payout clears nothing
    if (hold) matched = matched.map(l => ({ ...l, applied: 0 }));

    const status = hold ? 'held' : 'posted';
    if (have)
      db.run(
        `UPDATE gateway_payouts SET payout_date = ?, currency = ?, gross_amount = ?, fee_amount = ?, net_amount = ?, reported_net = ?,
                format = ?, format_verified = ?, line_count = ?, status = ?, hold_reason = ?, journal_entry_id = ?
          WHERE id = ? AND store_id = ?`,
        [
          payoutDate,
          currency,
          total('gross'),
          total('fee'),
          net,
          reportedNet,
          format,
          formatVerified ? 1 : 0,
          lines.length,
          status,
          hold,
          entry?.id ?? null,
          payoutId,
          storeId,
        ]
      );
    else
      db.run(
        `INSERT INTO gateway_payouts (id, store_id, provider, payout_ref, payout_key, payout_date, currency, gross_amount, fee_amount,
                net_amount, reported_net, cells_hash, format, format_verified, line_count, status, hold_reason, journal_entry_id,
                created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          payoutId,
          storeId,
          provider,
          payoutRef,
          payoutRef,
          payoutDate,
          currency,
          total('gross'),
          total('fee'),
          net,
          reportedNet,
          contentHash,
          format,
          formatVerified ? 1 : 0,
          lines.length,
          status,
          hold,
          entry?.id ?? null,
          userId,
          now,
        ]
      );
    for (const l of matched)
      db.run(
        `INSERT INTO gateway_payout_lines (id, payout_id, store_id, line_no, kind, transaction_ref, order_ref, payment_id, order_id,
                gross_amount, fee_amount, net_amount, applied_amount, review_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET line_no = excluded.line_no, payment_id = excluded.payment_id, order_id = excluded.order_id,
                applied_amount = excluded.applied_amount, review_reason = excluded.review_reason`,
        [
          l.id,
          payoutId,
          storeId,
          l.lineNo,
          l.kind,
          l.transactionRef,
          l.orderRef,
          l.paymentId,
          l.orderId,
          l.gross,
          l.fee,
          l.net,
          l.applied,
          l.reviewReason,
          now,
        ]
      );
    for (const id of gone)
      db.run(
        `UPDATE gateway_payout_lines SET cancelled_at = ?, cancelled_by = ?, cancelled_reason = 'not in the file read again'
          WHERE id = ? AND store_id = ?`,
        [now, userId, id, storeId]
      );
    return {
      outcome: status,
      payoutId,
      payoutRef,
      holdReason: hold,
      ...(errorCode ? { errorCode } : {}),
      entryId: entry?.id ?? null,
      entryNumber: entry?.entryNumber ?? null,
      net,
      fees: plan?.fees ?? total('fee'),
      salesApplied: plan?.salesApplied ?? 0,
      refundsApplied: plan?.refundsApplied ?? 0,
      unappliedCredit: plan?.unappliedCredit ?? 0,
      unappliedDebit: plan?.unappliedDebit ?? 0,
      shortfall: plan?.shortfall ?? 0,
      lineCount: lines.length,
      reviewCount: matched.filter(l => l.reviewReason).length,
    };
  });
}

function postPlan(
  db: SyncSql,
  storeId: string,
  a: {
    provider: string;
    payoutId: string;
    payoutRef: string;
    payoutDate: number;
    now: number;
    plan: GatewayEntryPlan;
  }
): { id: string; entryNumber: string } {
  const clearing = PROVIDER_TO_CASH_CODE[a.provider];
  const code = { bank: '1030', fees: '5810', clearing, unapplied: '2170' } as const;
  const ids = new Map<string, string>();
  const account = (k: keyof typeof code): string => {
    const have = ids.get(k);
    if (have) return have;
    const id = healableAccountId(db, storeId, code[k], a.now);
    ids.set(k, id);
    return id;
  };
  const lines: JournalLine[] = a.plan.lines.map(l => ({
    accountId: account(l.account),
    debit: l.debit,
    credit: l.credit,
    lineMemo: l.memo,
    // never `cod_remittances`: the courier sweep must not count these
    refTable: l.lineId ? 'gateway_payout_lines' : 'gateway_payouts',
    refId: l.lineId ?? a.payoutId,
  }));
  return postEntry(db, {
    storeId,
    source: 'gateway_payout',
    sourceId: `payout:${a.payoutId}`,
    memo: `Card payout — ${a.provider} ${a.payoutRef}`,
    memoAr: `تحويل شركة الدفع — ${a.provider} ${a.payoutRef}`,
    postedAt: a.payoutDate,
    lines,
    now: a.now,
  }).entry;
}

// ---------------------------------------------------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Undo one import. The entry gets a mirror entry (the original stays, marked reversed). The payout and its lines are kept and
 * marked as cancelled (when, who, why) with what they matched, the bank transactions matched to the entry are written on the
 * payout and released, and the reference is freed, so the same or a corrected file can be imported again. A held payout has no
 * entry and is only marked. A second undo changes nothing.
 */
function undoGatewayPayout(db: SyncSql, storeId: string, a: Args) {
  const payoutId = str(a.payoutId, 'payoutId');
  const reason = (optStr(a.reason, 'reason', 500) ?? '').trim();
  if (reason.length < 3) fail('BAD_ARGS', 'reason');
  const userId = optStr(a.userId, 'userId');
  const now = Date.now();
  return db.transactionSync(() => {
    const p = db.all(
      'SELECT id, payout_ref, status, journal_entry_id FROM gateway_payouts WHERE id = ? AND store_id = ?',
      [payoutId, storeId]
    )[0];
    if (!p) return fail('PAYOUT_NOT_FOUND', 'Payout not found', 404);
    const out = {
      alreadyUndone: p.status === 'undone',
      payoutRef: p.payout_ref as string,
      reversedEntry: false,
      bankLinesUnmatched: 0,
    };
    if (out.alreadyUndone) return out;
    // what was settled after the import goes back too, or 2170 would keep the settlement without its line
    for (const l of db.all(
      'SELECT id FROM gateway_payout_lines WHERE payout_id = ? AND store_id = ? AND gross_amount < 0 AND review_reason IS NOT NULL',
      [payoutId, storeId]
    ))
      reverseSettlements(db, { storeId, lineId: l.id as string, reason, userId, now });
    const entryId = p.journal_entry_id as string | null;
    let freed: string[] = [];
    if (entryId) {
      out.reversedEntry = reverseEntry(db, {
        storeId,
        entryId,
        reason: `Undo of card payout import: ${reason}`,
        reasonAr: `إلغاء استيراد تحويل شركة الدفع: ${reason}`,
        postedBy: userId,
        now,
      }).reversed;
      freed = db
        .all(
          'SELECT id FROM bank_transactions WHERE store_id = ? AND matched_journal_entry_id = ? ORDER BY id',
          [storeId, entryId]
        )
        .map(r => r.id as string);
      out.bankLinesUnmatched = db.run(
        `UPDATE bank_transactions SET matched_journal_entry_id = NULL, match_status = 'unmatched', confidence = 0
          WHERE store_id = ? AND matched_journal_entry_id = ?`,
        [storeId, entryId]
      ).changes;
    }
    db.run(
      `UPDATE gateway_payouts SET status = 'undone', payout_key = payout_key || '~undone~' || id, undone_at = ?, undone_by = ?, undone_reason = ?,
              undone_bank_transaction_ids = ?
        WHERE id = ? AND store_id = ?`,
      [now, userId, reason, freed.length ? JSON.stringify(freed) : null, payoutId, storeId]
    );
    db.run(
      `UPDATE gateway_payout_lines SET cancelled_at = ?, cancelled_by = ?, cancelled_reason = ?
        WHERE payout_id = ? AND store_id = ? AND cancelled_at IS NULL`,
      [now, userId, reason, payoutId, storeId]
    );
    return out;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The way out of 2170 for money the card company took (a chargeback, a refund the books did not know)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * What payout line `l` still holds on 2170, read from the ledger itself (mirror entries carry the same reference, so an undo
 * counts back by itself). Above zero = received and unexplained; below zero = taken and unexplained.
 */
const OPEN_ON_2170 = `(SELECT COALESCE(SUM(j.credit - j.debit), 0) FROM journal_lines j
    JOIN journal_entries e ON e.id = j.entry_id AND e.store_id = l.store_id
    JOIN accounts a ON a.id = j.account_id AND a.code = '2170'
   WHERE j.ref_table = 'gateway_payout_lines' AND j.ref_id = l.id)`;

const settlePrefix = (lineId: string) => `settle:${lineId}:`;

/** The settlements of one line, mirrors left out. `;` is the character after `:`, so this is an index range. */
const settlementsOf = (db: SyncSql, storeId: string, lineId: string): Row[] =>
  db.all(
    `SELECT id, status FROM journal_entries WHERE store_id = ? AND source = 'gateway_payout' AND source_id >= ? AND source_id < ?
        AND substr(source_id, -9) <> ':reversal'`,
    [storeId, settlePrefix(lineId), `settle:${lineId};`]
  );

interface SettleLine {
  kind: GatewayLineKind;
  orderId: string | null;
  provider: string;
  open: number;
}
function postedLine(db: SyncSql, storeId: string, a: Args): SettleLine {
  const r = db.all(
    `SELECT l.kind, l.order_id, l.cancelled_at, p.provider, p.status, ${OPEN_ON_2170} AS open
       FROM gateway_payout_lines l JOIN gateway_payouts p ON p.id = l.payout_id AND p.store_id = ?1
      WHERE l.id = ?2 AND l.payout_id = ?3 AND l.store_id = ?1`,
    [storeId, str(a.lineId, 'lineId'), str(a.payoutId, 'payoutId')]
  )[0];
  if (!r) return fail('PAYOUT_LINE_NOT_FOUND', 'Payout line not found', 404);
  // the payout first: an undo cancels its lines too, and "not in the books" is the reason to tell
  if (r.status !== 'posted')
    return fail('PAYOUT_NOT_POSTED', 'This payout is not in the books', 409);
  if (r.cancelled_at !== null) return fail('PAYOUT_LINE_NOT_FOUND', 'Payout line not found', 404);
  return {
    kind: r.kind as GatewayLineKind,
    orderId: (r.order_id as string | null) ?? null,
    provider: r.provider as string,
    open: Number(r.open),
  };
}

function reverseSettlements(
  db: SyncSql,
  a: { storeId: string; lineId: string; reason: string; userId: string | null; now: number }
): number {
  let n = 0;
  for (const e of settlementsOf(db, a.storeId, a.lineId)) {
    if (e.status !== 'posted') continue;
    // the part that had cleared the card clearing account gives its room back
    const cleared = Number(
      db.all(
        `SELECT COALESCE(SUM(j.debit), 0) AS s FROM journal_lines j JOIN accounts c ON c.id = j.account_id AND c.code IN ('1000', '1010')
          WHERE j.entry_id = ?`,
        [e.id]
      )[0].s
    );
    reverseEntry(db, {
      storeId: a.storeId,
      entryId: e.id as string,
      reason: `Undo of a card payout line settlement: ${a.reason}`,
      reasonAr: `إلغاء تسوية بند من تحويل شركة الدفع: ${a.reason}`,
      postedBy: a.userId,
      now: a.now,
    });
    if (cleared > 0)
      db.run(
        'UPDATE gateway_payout_lines SET applied_amount = applied_amount - ? WHERE id = ? AND store_id = ?',
        [cleared, a.lineId, a.storeId]
      );
    n++;
  }
  return n;
}

/**
 * Settle what one line still holds on the debit side of 2170. It books, it moves no money and changes no order:
 *   - `booked`: the refund is in the books by now. DR card clearing / CR 2170, at most what the order's refunds took off the
 *     clearing account and no other payout line used; the rest stays open.
 *   - `loss`: the merchant accepts it as lost. DR 5920 Write-off / CR 2170, all of it. Refused while the order has a booked
 *     refund that no payout line used: the books already carry that cost, a loss would count it twice.
 * A second call finds nothing open and changes nothing.
 */
function settleGatewayPayoutLine(db: SyncSql, storeId: string, a: Args) {
  const lineId = str(a.lineId, 'lineId');
  const as = a.as === 'booked' || a.as === 'loss' ? a.as : fail('BAD_ARGS', 'as');
  const reason = (optStr(a.reason, 'reason', 500) ?? '').trim();
  if (reason.length < 3) fail('BAD_ARGS', 'reason');
  const userId = optStr(a.userId, 'userId');
  const now = Date.now();
  return db.transactionSync(() => {
    const l = postedLine(db, storeId, a);
    const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
      storeId,
    ])[0];
    if (!cfg || !cfg.accounting_enabled)
      fail('ACCOUNTING_DISABLED', 'The books of this store are switched off', 409);
    // a carried-over shortfall is not a loss: the earlier payout already explains it
    if (l.open > 0 || l.kind === 'carry_over')
      fail('PAYOUT_LINE_NOT_SETTLEABLE', 'Only money the card company took can be settled', 409);
    const open = -l.open;
    if (open === 0) return { settled: 0, stillOpen: 0, entryId: null };
    const clearing = PROVIDER_TO_CASH_CODE[l.provider];
    const refundRoom =
      l.orderId && (l.kind === 'refund' || l.kind === 'chargeback')
        ? roomReader(db, storeId, clearing).order(l.orderId).refund
        : 0;
    if (as === 'loss' && refundRoom > 0)
      fail(
        'REFUND_IN_BOOKS',
        'The refund of this order is already in the books: match the line to it instead',
        409
      );
    let amount = open;
    if (as === 'booked') {
      amount = Math.min(open, refundRoom);
      if (amount <= 0)
        fail('REFUND_NOT_IN_BOOKS', 'The books have no open refund for this line', 409);
      db.run(
        'UPDATE gateway_payout_lines SET applied_amount = applied_amount + ? WHERE id = ? AND store_id = ?',
        [amount, lineId, storeId]
      );
    }
    const ref = { refTable: 'gateway_payout_lines', refId: lineId };
    const entry = postEntry(db, {
      storeId,
      source: 'gateway_payout',
      // numbered: a line can be settled again after an undo
      sourceId: `${settlePrefix(lineId)}${settlementsOf(db, storeId, lineId).length + 1}`,
      memo:
        as === 'loss'
          ? `Card payout line written off: ${reason}`
          : `Card payout line matched to a booked refund: ${reason}`,
      memoAr:
        as === 'loss'
          ? `شطب بند من تحويل شركة الدفع: ${reason}`
          : `ربط بند من تحويل شركة الدفع باسترداد مسجل: ${reason}`,
      postedAt: now,
      postedBy: userId,
      lines: [
        {
          accountId: healableAccountId(db, storeId, as === 'loss' ? '5920' : clearing, now),
          debit: amount,
          credit: 0,
          ...ref,
        },
        {
          accountId: healableAccountId(db, storeId, '2170', now),
          debit: 0,
          credit: amount,
          ...ref,
        },
      ],
      now,
    }).entry;
    return { settled: amount, stillOpen: open - amount, entryId: entry.id };
  });
}

/** Take the settlements of one line back (a dispute won later, a mistake). A second call changes nothing. */
function unsettleGatewayPayoutLine(db: SyncSql, storeId: string, a: Args) {
  const lineId = str(a.lineId, 'lineId');
  const reason = (optStr(a.reason, 'reason', 500) ?? '').trim();
  if (reason.length < 3) fail('BAD_ARGS', 'reason');
  const userId = optStr(a.userId, 'userId');
  return db.transactionSync(() => {
    postedLine(db, storeId, a);
    return {
      reversed: reverseSettlements(db, { storeId, lineId, reason, userId, now: Date.now() }),
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Lines written off as a loss whose order got a booked refund afterwards: the same cost is in the books twice until the loss is
 * taken back and the line matched to the refund.
 */
function lossesWithRefund(db: SyncSql, storeId: string): string[] {
  const rooms = new Map<string, ReturnType<typeof roomReader>>();
  return db
    .all(
      `SELECT DISTINCT l.id, l.order_id, p.provider
         FROM journal_entries e
         JOIN journal_lines j ON j.entry_id = e.id AND j.ref_table = 'gateway_payout_lines' AND j.debit > 0
         JOIN accounts a ON a.id = j.account_id AND a.code = '5920'
         JOIN gateway_payout_lines l ON l.id = j.ref_id AND l.store_id = ?1 AND l.order_id IS NOT NULL AND l.cancelled_at IS NULL
         JOIN gateway_payouts p ON p.id = l.payout_id AND p.store_id = ?1 AND p.status = 'posted'
        WHERE e.store_id = ?1 AND e.source = 'gateway_payout' AND e.status = 'posted'
          AND e.source_id >= 'settle:' AND e.source_id < 'settle;'`,
      [storeId]
    )
    .filter(r => {
      const clearing = PROVIDER_TO_CASH_CODE[r.provider as string];
      const reader = rooms.get(clearing) ?? roomReader(db, storeId, clearing);
      rooms.set(clearing, reader);
      return reader.order(r.order_id as string).refund > 0;
    })
    .map(r => r.id as string);
}

/**
 * A line a person must still look at: marked at import, and for a posted payout not settled since; or a loss whose refund was
 * booked later (`ids` = the parameter with those line ids as JSON).
 */
const needsReview = (ids: string) =>
  `((l.review_reason IS NOT NULL AND (p.status <> 'posted' OR ${OPEN_ON_2170} <> 0)) OR l.id IN (SELECT value FROM json_each(${ids})))`;

/**
 * The newest payouts and what is open for review. The two sides of 2170 are reported apart: one net figure would let a 500
 * chargeback hide 500 of unmatched sales.
 */
function listGatewayPayouts(db: SyncSql, storeId: string, a: Args) {
  const limit = Math.min(Math.max(optInt(a.limit, 'limit') ?? 50, 1), 200);
  const offset = Math.max(optInt(a.offset, 'offset') ?? 0, 0);
  const losses = lossesWithRefund(db, storeId);
  const payouts = db
    .all(
      `SELECT p.id, p.provider, p.payout_ref, p.payout_date, p.currency, p.gross_amount, p.fee_amount, p.net_amount, p.reported_net,
              p.format, p.format_verified, p.line_count, p.status, p.hold_reason, p.journal_entry_id, p.created_at, p.undone_at,
              p.undone_reason,
              (SELECT COUNT(*) FROM gateway_payout_lines l WHERE l.payout_id = p.id AND l.store_id = ?1 AND l.cancelled_at IS NULL AND ${needsReview('?4')}) AS review
         FROM gateway_payouts p WHERE p.store_id = ?1 ORDER BY p.payout_date DESC, p.rowid DESC LIMIT ?2 OFFSET ?3`,
      [storeId, limit, offset, JSON.stringify(losses)]
    )
    .map(r => ({
      id: r.id as string,
      provider: r.provider as string,
      payoutRef: r.payout_ref as string,
      payoutDate: new Date(r.payout_date as number),
      currency: r.currency as string,
      gross: r.gross_amount as number,
      fees: r.fee_amount as number,
      net: r.net_amount as number,
      reportedNet: (r.reported_net as number | null) ?? null,
      format: r.format as string,
      formatVerified: !!r.format_verified,
      lineCount: r.line_count as number,
      status: r.status as 'posted' | 'held' | 'undone',
      holdReason: (r.hold_reason as GatewayHoldReason | null) ?? null,
      journalEntryId: (r.journal_entry_id as string | null) ?? null,
      reviewCount: r.review as number,
      createdAt: new Date(r.created_at as number),
      undoneAt: r.undone_at === null ? null : new Date(r.undone_at as number),
      undoneReason: (r.undone_reason as string | null) ?? null,
    }));
  const open = db.all(
    `SELECT COALESCE(SUM(CASE WHEN x.open > 0 THEN x.open ELSE 0 END), 0) AS credit,
            COALESCE(SUM(CASE WHEN x.open < 0 AND x.kind <> 'carry_over' THEN -x.open ELSE 0 END), 0) AS debit,
            COALESCE(SUM(CASE WHEN x.open < 0 AND x.kind = 'carry_over' THEN -x.open ELSE 0 END), 0) AS carried
       FROM (SELECT l.kind, ${OPEN_ON_2170} AS open
               FROM gateway_payout_lines l JOIN gateway_payouts p ON p.id = l.payout_id AND p.store_id = ?1 AND p.status = 'posted'
              WHERE l.store_id = ?1 AND l.cancelled_at IS NULL AND (l.review_reason IS NOT NULL OR l.kind = 'carry_over')) x`,
    [storeId]
  )[0];
  const totals = db.all(
    `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN status = 'held' THEN 1 ELSE 0 END), 0) AS held,
            COALESCE(SUM(CASE WHEN status = 'posted' AND net_amount < 0 THEN -net_amount ELSE 0 END), 0) AS shortfall
       FROM gateway_payouts WHERE store_id = ?`,
    [storeId]
  )[0];
  return {
    payouts,
    total: totals.n as number,
    held: totals.held as number,
    /** received, but no booked sale explains it */
    unappliedCredit: open.credit as number,
    /** taken by the card company, but no booked refund explains it */
    unappliedDebit: open.debit as number,
    /** payouts below zero that a later payout has not carried over yet */
    shortfallOpen: (totals.shortfall as number) - (open.carried as number),
    /** lines written off as a loss whose refund was booked later, over every payout and not only this page */
    lossesToReview: losses.length,
  };
}

/** Every line of one payout that was not cancelled, or only those a person must look at. */
function gatewayPayoutLines(db: SyncSql, storeId: string, a: Args) {
  const payoutId = str(a.payoutId, 'payoutId');
  if (
    !db.all('SELECT 1 FROM gateway_payouts WHERE id = ? AND store_id = ?', [payoutId, storeId])[0]
  )
    fail('PAYOUT_NOT_FOUND', 'Payout not found', 404);
  const losses = lossesWithRefund(db, storeId);
  return db
    .all(
      `SELECT l.id, l.line_no, l.kind, l.transaction_ref, l.order_ref, l.payment_id, l.order_id, l.gross_amount, l.fee_amount,
              l.net_amount, l.applied_amount, l.review_reason, ${OPEN_ON_2170} AS open
         FROM gateway_payout_lines l JOIN gateway_payouts p ON p.id = l.payout_id AND p.store_id = ?2
        WHERE l.payout_id = ?1 AND l.store_id = ?2 AND l.cancelled_at IS NULL AND (?3 = 0 OR ${needsReview('?4')}) ORDER BY l.line_no`,
      [payoutId, storeId, a.onlyReview === true ? 1 : 0, JSON.stringify(losses)]
    )
    .map(r => ({
      id: r.id as string,
      lineNo: r.line_no as number,
      kind: r.kind as GatewayLineKind,
      transactionRef: (r.transaction_ref as string | null) ?? null,
      orderRef: (r.order_ref as string | null) ?? null,
      paymentId: (r.payment_id as string | null) ?? null,
      orderId: (r.order_id as string | null) ?? null,
      gross: (r.gross_amount as number | null) ?? null,
      fee: (r.fee_amount as number | null) ?? null,
      net: (r.net_amount as number | null) ?? null,
      applied: r.applied_amount as number,
      /** still on 2170: above zero received, below zero taken */
      open: Number(r.open),
      reviewReason: losses.includes(r.id as string)
        ? 'refund_booked_after_loss'
        : ((r.review_reason as string | null) ?? null),
    }));
}

export const GATEWAY_PAYOUT_OPS = {
  importGatewayPayout,
  undoGatewayPayout,
  listGatewayPayouts,
  gatewayPayoutLines,
  gatewayPayoutTwin,
  settleGatewayPayoutLine,
  unsettleGatewayPayoutLine,
} as const;
