/**
 * Reads a card company's settlement file (CSV) into payouts (register row 629). Pure: no database, no clock, no logging.
 *
 * NOTHING HERE IS PROVEN YET. No real settlement file of any card company was available, so every column name below is an
 * ASSUMPTION and every format says `verified: false`; the import route stays behind a super-admin switch until one real file has
 * been read end to end (Ruling PAYOUT-PAPERS-1). When it has, correct the names, set `verified` and pin the shape with a test.
 *
 * A row is never dropped: one that cannot be read comes back as `unreadable` with a reason, and the ledger side then holds its
 * whole payout (packages/repo/src/do/gateway-payouts.ts). Payer names, card numbers and raw rows are not returned.
 */
import { createHash } from 'node:crypto';
import { tryToMinor, zonedDayStart } from '@ebda/shared';
import { parseCsvRecords } from '../../services/csv-import';

type LineKind =
  | 'sale'
  | 'refund'
  | 'chargeback'
  | 'fee'
  | 'adjustment'
  | 'carry_over'
  | 'unknown'
  | 'unreadable';

interface SettlementLine {
  /** the row's place in the file, the header not counted */
  lineNo: number;
  kind: LineKind;
  transactionRef: string | null;
  orderRef: string | null;
  /** signed piastres; null where the cell could not be read */
  gross: number | null;
  fee: number | null;
  net: number | null;
  problem?: string;
}

interface SettlementPayout {
  payoutRef: string;
  payoutDate: Date;
  currency: string;
  /** the deposit the file states for the whole payout, when it has that column */
  reportedNet: number | null;
  contentHash: string;
  lines: SettlementLine[];
}

type Column =
  | 'payoutRef'
  | 'date'
  | 'orderRef'
  | 'transactionRef'
  | 'kind'
  | 'gross'
  | 'fee'
  | 'feeVat'
  | 'net'
  | 'currency'
  | 'total';

interface SettlementFormat {
  id: string;
  verified: boolean;
  columns: Record<Column, readonly string[]>;
}

/** Assumed names, see the file header. Any amount column may end in `_piastres` (then it holds whole piastres). */
// pq-allow(unused-export): test seam, imported by tests/unit/gateway-settlement-parser.test.ts
export const SETTLEMENT_FORMATS = {
  kashier: {
    id: 'kashier-assumed-1',
    verified: false,
    columns: {
      payoutRef: [
        'settlement_id',
        'settlement_reference',
        'payout_id',
        'payout_reference',
        'transfer_id',
      ],
      date: ['settlement_date', 'payout_date', 'transfer_date'],
      // OUR id, sent to Kashier when the payment page opens: it is what `payments.transaction_id` holds for Kashier
      orderRef: ['merchant_order_id', 'order_id', 'order_reference'],
      transactionRef: ['transaction_id', 'kashier_transaction_id'],
      kind: ['type', 'transaction_type', 'operation'],
      gross: ['amount', 'gross', 'gross_amount', 'transaction_amount'],
      fee: ['fee', 'fees', 'total_fees', 'commission'],
      feeVat: ['fee_vat', 'fees_vat', 'vat'],
      net: ['net', 'net_amount', 'settled_amount'],
      currency: ['currency'],
      total: ['settlement_total', 'payout_total', 'transfer_amount'],
    },
  },
} as const satisfies Record<string, SettlementFormat>;

export type SettlementProvider = keyof typeof SETTLEMENT_FORMATS;

export class SettlementFileError extends Error {
  constructor(
    readonly code: 'EMPTY_FILE' | 'UNKNOWN_COLUMNS' | 'TOO_MANY_LINES',
    message: string
  ) {
    super(message);
    this.name = 'SettlementFileError';
  }
}

const MAX_LINES = 5000;
const MAX_REF = 128;

const KINDS: Record<string, LineKind> = {
  sale: 'sale',
  pay: 'sale',
  payment: 'sale',
  capture: 'sale',
  purchase: 'sale',
  refund: 'refund',
  partial_refund: 'refund',
  chargeback: 'chargeback',
  dispute: 'chargeback',
  fee: 'fee',
  fees: 'fee',
  adjustment: 'adjustment',
  carry_over: 'carry_over',
  carried_over: 'carry_over',
  previous_balance: 'carry_over',
};

const norm = (h: string) =>
  h
    .normalize('NFKC')
    .replace(/[\u200e\u200f\ufeff]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

const sha = (parts: readonly string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

type AmountCell = { value: number | null; bad: boolean };

/** '' = the cell says nothing (not bad). A comma is a thousands mark only in its place: `1,50` is refused, not read as 150. */
function amount(raw: string, inPiastres: boolean): AmountCell {
  const t = raw.trim();
  if (t === '') return { value: null, bad: false };
  if (t.includes(',') && !/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t))
    return { value: null, bad: true };
  const plain = t.replace(/,/g, '');
  const n = inPiastres
    ? /^[+-]?\d+$/.test(plain)
      ? Number(plain)
      : null
    : tryToMinor(plain, 'EGP');
  // the ledger tables hold 32-bit piastres
  return n === null || Math.abs(n) > 2147483647
    ? { value: null, bad: true }
    : { value: n, bad: false };
}

/** Only `YYYY-MM-DD` (a time after it is ignored). `05/06/2026` can be two different days, so it is not guessed. */
function cairoDay(raw: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(raw.trim());
  if (!m) return null;
  const check = new Date(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== m[1]) return null;
  return zonedDayStart(m[1], 'Africa/Cairo') ?? null;
}

/**
 * @param fallbackDate the date a payout gets when its own cannot be read (that payout is held anyway)
 */
export function parseSettlementFile(
  text: string,
  provider: SettlementProvider,
  fallbackDate: Date
): { format: string; verified: boolean; payouts: SettlementPayout[] } {
  const format: SettlementFormat = SETTLEMENT_FORMATS[provider];
  const records = parseCsvRecords(text);
  if (records.length < 2)
    throw new SettlementFileError('EMPTY_FILE', 'The file has no lines under its header');
  if (records.length - 1 > MAX_LINES)
    throw new SettlementFileError('TOO_MANY_LINES', `At most ${MAX_LINES} lines per file`);

  const headers = records[0].fields.map(norm);
  const find = (c: Column) => {
    for (const name of format.columns[c]) {
      const i = headers.indexOf(name);
      if (i >= 0) return { i, piastres: false };
      const j = headers.indexOf(`${name}_piastres`);
      if (j >= 0) return { i: j, piastres: true };
    }
    return null;
  };
  const col = Object.fromEntries(
    (Object.keys(format.columns) as Column[]).map(c => [c, find(c)])
  ) as Record<Column, { i: number; piastres: boolean } | null>;
  if (!col.date || !(col.gross || col.net) || !(col.orderRef || col.transactionRef))
    throw new SettlementFileError(
      'UNKNOWN_COLUMNS',
      'The header needs a payout date, an amount, and an order or transaction reference'
    );

  interface Group {
    ref: string;
    day: Date | null;
    /** the lines whose sign was a guess, by line number */
    unclear: Set<number>;
    currencies: Set<string>;
    totals: Set<number>;
    cells: string[];
    lines: SettlementLine[];
  }
  const groups = new Map<string, Group>();

  records.slice(1).forEach((rec, index) => {
    const cell = (c: Column) => (col[c] ? (rec.fields[col[c]!.i] ?? '').trim() : '');
    const money = (c: Column) => amount(cell(c), col[c]?.piastres ?? false);
    const problems: string[] = [];

    const rawDate = cell('date');
    const day = cairoDay(rawDate);
    if (!day) problems.push('bad_date');
    let ref = cell('payoutRef');
    if (ref.length > MAX_REF) {
      ref = `long:${sha([ref]).slice(0, 32)}`;
      problems.push('payout_reference_too_long');
    }
    if (!ref) {
      // No reference in this file: the payouts of one day are one payout. A second, different file for the same day is then a
      // CONFLICT (nothing changes) instead of a second bank deposit in the books.
      ref = `day:${day ? rawDate.trim().slice(0, 10) : `unknown-${sha([rawDate]).slice(0, 16)}`}`;
      if (col.payoutRef) problems.push('no_payout_reference');
    }

    const { signUnclear, ...line } = readRow(cell, money, !!col.kind, problems);
    const g: Group = groups.get(ref) ?? {
      ref,
      day,
      unclear: new Set(),
      currencies: new Set(),
      totals: new Set(),
      cells: [],
      lines: [],
    };
    groups.set(ref, g);
    if (g.day?.getTime() !== day?.getTime() && line.kind !== 'unreadable')
      Object.assign(line, { kind: 'unreadable', problem: 'two_dates_in_one_payout' });
    g.currencies.add((cell('currency') || 'EGP').toUpperCase().slice(0, 8));
    const total = money('total');
    if (total.bad && line.kind !== 'unreadable')
      Object.assign(line, { kind: 'unreadable', problem: 'bad_payout_total' });
    if (total.value !== null) g.totals.add(total.value);
    // the row as the file has it, so any later change to it is seen, also in a column that is not read
    g.cells.push(sha(rec.fields.map(f => f.trim())));
    g.lines.push({ ...line, lineNo: index + 1 });
    if (signUnclear) g.unclear.add(index + 1);
  });

  return {
    format: format.id,
    verified: format.verified,
    payouts: [...groups.values()].map(g => {
      // A positive amount on a refund-like row may be money taken or given back (a won dispute). Only the deposit the file
      // states can prove the guess: with it a wrong one is a `total_mismatch`, without it the payout is held here.
      if (g.totals.size === 0)
        g.lines = g.lines.map(l =>
          g.unclear.has(l.lineNo) && l.kind !== 'unreadable'
            ? { ...l, kind: 'unreadable', problem: 'sign_unclear' }
            : l
        );
      // two stated totals for one deposit cannot both be right: hold it on the first line
      if (g.totals.size > 1 && g.lines[0].kind !== 'unreadable')
        g.lines[0] = { ...g.lines[0], kind: 'unreadable', problem: 'two_totals_in_one_payout' };
      return {
        payoutRef: g.ref,
        payoutDate: g.day ?? fallbackDate,
        currency: g.currencies.size === 1 ? [...g.currencies][0] : 'MIXED',
        reportedNet: g.totals.size === 1 ? [...g.totals][0] : null,
        // sorted: the same rows in another order are the same payout
        contentHash: sha([...g.cells].sort()),
        lines: g.lines,
      };
    }),
  };
}

function readRow(
  cell: (c: Column) => string,
  money: (c: Column) => AmountCell,
  hasKind: boolean,
  problems: string[]
): Omit<SettlementLine, 'lineNo'> & { signUnclear: boolean } {
  const reference = (c: 'orderRef' | 'transactionRef') => {
    const v = cell(c);
    if (v.length <= MAX_REF) return v || null;
    problems.push('reference_too_long');
    return null;
  };
  const transactionRef = reference('transactionRef');
  const orderRef = reference('orderRef');
  const g = money('gross');
  const f = money('fee');
  const v = money('feeVat');
  const n = money('net');
  if (g.bad || f.bad || v.bad || n.bad) problems.push('bad_amount');

  const rawKind = norm(cell('kind'));
  let kind: LineKind = hasKind
    ? (KINDS[rawKind] ?? 'unknown')
    : (g.value ?? n.value ?? 0) >= 0
      ? 'sale'
      : 'unknown';
  const takesMoney =
    kind === 'refund' || kind === 'chargeback' || kind === 'carry_over' || kind === 'fee';
  let signUnclear = false;

  // the fee and the VAT on it are one cost (5810); either may be missing
  const hasFee = f.value !== null || v.value !== null;
  let fee: number | null = hasFee ? (f.value ?? 0) + (v.value ?? 0) : null;
  let gross = g.value;
  let net = n.value;
  if (!problems.length) {
    // some files print a refund or a fee as a positive number; a negative net beside it says the same, clearly
    if (takesMoney && (gross ?? net ?? 0) > 0) {
      signUnclear = !(net !== null && net < 0);
      if (gross !== null) gross = -gross;
      if (net !== null && net > 0) net = -net;
    }
    if (gross === null && net !== null) gross = net + (fee ?? 0);
    if (gross !== null && fee === null) fee = net !== null ? gross - net : 0;
    if (gross !== null && fee !== null && net === null) net = gross - fee;
    if (gross === null || fee === null || net === null) problems.push('no_amount');
    else if (net !== gross - fee) problems.push('amounts_disagree');
  }
  if (problems.length) kind = 'unreadable';
  return {
    kind,
    transactionRef,
    orderRef,
    gross,
    fee,
    net,
    signUnclear,
    ...(problems.length ? { problem: problems[0] } : {}),
  };
}
