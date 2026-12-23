import { MoneyError, type SyncSql } from './sync-sql';
import {
  discardedByItem,
  MANUAL_RETURN_METHODS,
  offWalletStoreCredit,
  paidBackOutside,
  queueMoneyAlert,
  recordClampedRefundJournal,
  refundableBalance,
} from './refundable';
import { replayRefundJournals, resolveReturnRefundLegs } from './returns';
import { mulDivRound } from './tax';

/**
 * General ledger on the StoreDO (INFRA-CF-1 PR D2b-3, Ruling CF-LEDGER-1). Port of
 * apps/api/src/services/accounting/journal.service.ts (`postEntry`, `reverseEntry`), `sequence.service.ts` (`nextSequence`)
 * and `posting/order-posting.ts` + `posting/refund-posting.ts`. Pure synchronous functions over `SyncSql`; every query is
 * scoped by `store_id`; integers only (piastres).
 *
 * Idempotency is in the data: `(store_id, source, source_id)` is the entry's identity (the same partial unique index the
 * Postgres twin has), so a replay returns the existing entry and posts nothing. A reversal is keyed `<sourceId>:reversal`
 * and marks the original `reversed`; reversing twice is a no-op.
 *
 * Differences kept on purpose, each stated in CF-LEDGER-1:
 *   - a missing system account is `ACCOUNT_NOT_FOUND` (409), not self-healed from `COA_TEMPLATE` (the template lives in the
 *     API package; the import carries the store's accounts across);
 *   - the wallet tender is journaled as in Ruling WALLET-GL-1: DR 2150 for `wallet_amount`, DR cash for the rest; wallet
 *     movements (`postWalletMovementJournal`) self-heal 2150 / 4100 / 5950 like the Postgres twin;
 *   - partial-return adjustments (`postPartialReturnJournal`) live in `do/returns.ts` (Ruling CF-RETURNS-1).
 */

export const PROVIDER_TO_CASH_CODE: Record<string, string> = {
  paymob: '1000',
  kashier: '1010',
  fawry: '1000',
  geidea: '1010',
  cod: '1020',
  instapay: '1000',
};

export interface JournalLine {
  accountId: string;
  debit: number;
  credit: number;
  lineMemo?: string;
  refTable?: string;
  refId?: string;
}
export interface JournalEntryRow {
  id: string;
  entryNumber: string;
  status: string;
}

const err = (code: string, message: string, status = 409) => new MoneyError(code, message, status);

/** `JE-<year>-<6 digits>`: one statement claims the number, like the Postgres upsert. */
export function nextJournalNumber(db: SyncSql, storeId: string, now: number): string {
  db.run(
    `INSERT INTO sequences (store_id, kind, next, updated_at) VALUES (?1, 'journal', 2, ?2)
     ON CONFLICT (store_id, kind) DO UPDATE SET next = sequences.next + 1, updated_at = ?2`,
    [storeId, now]
  );
  const n = db.all("SELECT next - 1 AS n FROM sequences WHERE store_id = ? AND kind = 'journal'", [
    storeId,
  ])[0].n as number;
  return `JE-${new Date(now).getUTCFullYear()}-${String(n).padStart(6, '0')}`;
}

export function systemAccountId(db: SyncSql, storeId: string, code: string): string {
  const r = db.all('SELECT id FROM accounts WHERE store_id = ? AND code = ?', [storeId, code])[0];
  if (!r)
    throw err(
      'ACCOUNT_NOT_FOUND',
      `System account ${code} not found for this store - seed the chart of accounts`
    );
  return r.id as string;
}

/**
 * ACCT-AUDIT-4: the first instant of the OPEN period, or 0 when no month is closed. The merchant closes a month through the
 * server-owned `settings.accountingLock = { through: 'YYYY-MM-DD', untilMs }` (`untilMs` = the end of that Cairo day, exclusive);
 * the setting is mirrored into `store_config.settings`. An entry whose posting date is earlier than this is in a closed month.
 */
export function periodLockMs(db: SyncSql, storeId: string): number {
  const row = db.all('SELECT settings FROM store_config WHERE store_id = ?', [storeId])[0];
  const raw = row?.settings;
  if (raw === undefined || raw === null) return 0;
  try {
    const settings = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const ms = (settings as { accountingLock?: { untilMs?: unknown } }).accountingLock?.untilMs;
    return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
  } catch {
    return 0;
  }
}

/** Idempotent post. Validates DR = CR and at least one line. A manual entry into a closed month is refused (409
 *  PERIOD_LOCKED); a system entry (a late job, a back-dated document) is posted on the first open instant instead, so the
 *  closed months never change and the job does not fail. */
export function postEntry(
  db: SyncSql,
  a: {
    storeId: string;
    source: string;
    sourceId?: string;
    memo?: string;
    memoAr?: string;
    postedAt?: number;
    postedBy?: string | null;
    lines: JournalLine[];
    now?: number;
  }
): { entry: JournalEntryRow; created: boolean } {
  const now = a.now ?? Date.now();
  if (a.lines.length === 0)
    throw err('JOURNAL_EMPTY', 'Journal entry requires at least one line', 400);
  for (const l of a.lines)
    if (
      !Number.isSafeInteger(l.debit) ||
      !Number.isSafeInteger(l.credit) ||
      l.debit < 0 ||
      l.credit < 0
    )
      throw err('JOURNAL_BAD_AMOUNT', 'journal amounts are non-negative integers of piastres', 400);
  const dr = a.lines.reduce((s, l) => s + l.debit, 0);
  const cr = a.lines.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr)
    throw err('JOURNAL_UNBALANCED', `Journal lines unbalanced: DR=${dr} CR=${cr}`, 400);
  return db.transactionSync(() => {
    if (a.sourceId) {
      const have = db.all(
        'SELECT id, entry_number, status FROM journal_entries WHERE store_id = ? AND source = ? AND source_id = ?',
        [a.storeId, a.source, a.sourceId]
      )[0];
      if (have)
        return {
          entry: {
            id: have.id as string,
            entryNumber: have.entry_number as string,
            status: have.status as string,
          },
          created: false,
        };
    }
    const id = crypto.randomUUID();
    const entryNumber = nextJournalNumber(db, a.storeId, now);
    let postedAt = a.postedAt ?? now;
    const open = periodLockMs(db, a.storeId);
    if (postedAt < open) {
      if (a.source === 'manual')
        throw err('PERIOD_LOCKED', 'That month is closed; post the entry in the open period', 409);
      postedAt = open;
    }
    db.run(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, memo, memo_ar, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?)`,
      [
        id,
        a.storeId,
        entryNumber,
        postedAt,
        a.source,
        a.sourceId ?? null,
        a.memo ?? null,
        a.memoAr ?? null,
        now,
      ]
    );
    for (const l of a.lines)
      db.run(
        `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, line_memo, ref_table, ref_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          id,
          l.accountId,
          l.debit,
          l.credit,
          l.lineMemo ?? null,
          l.refTable ?? null,
          l.refId ?? null,
          now,
        ]
      );
    return { entry: { id, entryNumber, status: 'posted' }, created: true };
  });
}

/** Mirror an entry (debits become credits) and mark the original `reversed`. Reversing an already reversed entry is a no-op. */
export function reverseEntry(
  db: SyncSql,
  a: {
    storeId: string;
    entryId: string;
    reason?: string;
    reasonAr?: string;
    postedBy?: string | null;
    now?: number;
  }
): { reversed: boolean; reversalId: string | null } {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const o = db.all(
      'SELECT id, entry_number, source, source_id, status FROM journal_entries WHERE id = ? AND store_id = ?',
      [a.entryId, a.storeId]
    )[0];
    if (!o) throw err('JOURNAL_NOT_FOUND', `JournalEntry ${a.entryId} not found`, 404);
    if (o.status === 'reversed') return { reversed: false, reversalId: null };
    const id = crypto.randomUUID();
    db.run(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, memo, memo_ar, status, posted_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
      [
        id,
        a.storeId,
        nextJournalNumber(db, a.storeId, now),
        now,
        o.source,
        o.source_id ? `${o.source_id as string}:reversal` : null,
        a.reason ?? `Reversal of ${o.entry_number as string}`,
        a.reasonAr ?? a.reason ?? `إلغاء قيد ${o.entry_number as string}`,
        a.postedBy ?? null,
        now,
      ]
    );
    for (const l of db.all(
      'SELECT account_id, debit, credit, line_memo, line_memo_ar, ref_table, ref_id FROM journal_lines WHERE entry_id = ?',
      [a.entryId]
    ))
      db.run(
        `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, line_memo, line_memo_ar, ref_table, ref_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          id,
          l.account_id,
          l.credit,
          l.debit,
          l.line_memo,
          l.line_memo_ar,
          l.ref_table,
          l.ref_id,
          now,
        ]
      );
    db.run(
      "UPDATE journal_entries SET status = 'reversed', reversed_by_id = ? WHERE id = ? AND store_id = ?",
      [id, a.entryId, a.storeId]
    );
    return { reversed: true, reversalId: id };
  });
}

/**
 * The GL for an order that is paid: the sale entry (`sourceId = orderId`) and the COGS entry (`<orderId>:cogs`).
 * Returns why nothing was posted instead of throwing for a state the Postgres twin skips quietly.
 */
export function postOrderSaleJournal(
  db: SyncSql,
  a: { storeId: string; orderId: string; now?: number; deferCodApply?: boolean }
): {
  posted: boolean;
  skipped?: string;
  entries: number;
  codReceiptApplied?: number;
  codReceiptApplyError?: string;
} {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const o = db.all(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.subtotal, o.discount, o.tax, o.shipping, o.total,
              o.tax_included_in_price, o.wallet_amount, o.cod_fee, o.coupon_code, pr.name AS promotion_name
         FROM orders o LEFT JOIN promotions pr ON pr.id = o.applied_promotion_id AND pr.store_id = o.store_id
        WHERE o.id = ? AND o.store_id = ? AND o.deleted_at IS NULL`,
      [a.orderId, a.storeId]
    )[0];
    if (!o) return { posted: false, skipped: 'order_not_found', entries: 0 };
    if (o.payment_status !== 'paid') return { posted: false, skipped: 'not_paid', entries: 0 };
    if (o.status === 'cancelled' || o.status === 'refunded')
      return { posted: false, skipped: 'order_reversed', entries: 0 };
    const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
      a.storeId,
    ])[0];
    if (!cfg || !cfg.accounting_enabled)
      return { posted: false, skipped: 'accounting_disabled', entries: 0 };

    // a sale booked late may already be partly refunded or disputed: its payment still says which cash account the money went to
    const paidBy = db.all(
      // (a link closed by the switch to cash, COD-SWITCH-1216, never names the cash account of this sale)
      "SELECT provider, method FROM payments WHERE order_id = ? AND status IN ('completed', 'partially_refunded', 'refunded', 'disputed') AND COALESCE(json_extract(metadata, '$.cancelReason'), '') <> 'switched_to_cash' ORDER BY created_at LIMIT 1",
      [a.orderId]
    )[0];
    const provider = (paidBy?.provider as string | undefined) ?? 'cod';
    // a bank transfer the merchant recorded by hand went to the bank, not to the cash drawer
    const cash =
      paidBy?.provider === 'cod' && paidBy.method === 'bank_transfer'
        ? healableAccountId(db, a.storeId, '1030', now)
        : systemAccountId(db, a.storeId, PROVIDER_TO_CASH_CODE[provider] ?? '1000');
    const revenue = systemAccountId(db, a.storeId, '4000');
    const taxPayable = systemAccountId(db, a.storeId, '2100');
    const shippingIncome = systemAccountId(db, a.storeId, '4010');
    const cogsAcc = systemAccountId(db, a.storeId, '5000');
    const inventoryAcc = systemAccountId(db, a.storeId, '1200');

    const total = o.total as number;
    const tax = o.tax as number;
    const wallet = (o.wallet_amount as number) ?? 0;
    const netRevenue =
      (o.subtotal as number) - (o.discount as number) - (o.tax_included_in_price ? tax : 0);
    const lever = o.coupon_code
      ? `coupon ${o.coupon_code as string}`
      : o.promotion_name
        ? `promotion "${o.promotion_name as string}"`
        : null;
    const ref = { refTable: 'orders', refId: o.id as string };
    const lines: JournalLine[] = [];
    // WALLET-GL-1: the wallet part is a tender like the others; no zero-value cash line for a wallet-only order
    if (wallet > 0)
      lines.push({
        accountId: systemAccountId(db, a.storeId, '2150'),
        debit: wallet,
        credit: 0,
        lineMemo: `Order ${o.order_number as string} paid with store credit`,
        ...ref,
      });
    if (total - wallet > 0)
      lines.push({
        accountId: cash,
        debit: total - wallet,
        credit: 0,
        lineMemo: `Order ${o.order_number as string} payment`,
        ...ref,
      });
    if (netRevenue > 0)
      lines.push({
        accountId: revenue,
        debit: 0,
        credit: netRevenue,
        lineMemo:
          (o.discount as number) > 0 && lever
            ? `Sales revenue (net of discount — ${lever})`
            : 'Sales revenue (net of discount)',
        ...ref,
      });
    if (tax > 0)
      lines.push({
        accountId: taxPayable,
        debit: 0,
        credit: tax,
        lineMemo: 'Tax collected',
        ...ref,
      });
    if ((o.shipping as number) > 0)
      lines.push({
        accountId: shippingIncome,
        debit: 0,
        credit: o.shipping as number,
        lineMemo: 'Shipping fee',
        ...ref,
      });
    // COD-FEE-INCOME-ACCOUNT-1216: the fee is in `total` (and its VAT in `tax`, already credited above), so it must be credited
    // too or DR exceeds CR and the whole sale journal is refused (JOURNAL_UNBALANCED).
    const codFee = Number(o.cod_fee ?? 0);
    if (codFee > 0)
      lines.push({
        accountId: healableAccountId(db, a.storeId, '4020', now),
        debit: 0,
        credit: codFee,
        lineMemo: 'Cash on delivery fee',
        ...ref,
      });
    let entries = 0;
    if (
      postEntry(db, {
        storeId: a.storeId,
        source: 'order',
        sourceId: o.id as string,
        memo: `Sale — Order ${o.order_number as string}`,
        memoAr: `بيع — طلب ${o.order_number as string}`,
        lines,
        now,
      }).created
    )
      entries++;

    let totalCogs = 0;
    const cogsLines: JournalLine[] = [];
    for (const it of db.all(
      'SELECT id, product_name, quantity, cost_price FROM order_items WHERE order_id = ? ORDER BY id',
      [a.orderId]
    )) {
      const cost = it.cost_price as number | null;
      if (!cost || cost <= 0) continue;
      const c = cost * (it.quantity as number);
      totalCogs += c;
      cogsLines.push(
        {
          accountId: cogsAcc,
          debit: c,
          credit: 0,
          lineMemo: `COGS — ${it.product_name as string} × ${it.quantity as number}`,
          refTable: 'order_items',
          refId: it.id as string,
        },
        {
          accountId: inventoryAcc,
          debit: 0,
          credit: c,
          lineMemo: `Inventory out — ${it.product_name as string} × ${it.quantity as number}`,
          refTable: 'order_items',
          refId: it.id as string,
        }
      );
    }
    if (
      totalCogs > 0 &&
      postEntry(db, {
        storeId: a.storeId,
        source: 'order',
        sourceId: `${o.id as string}:cogs`,
        memo: `COGS — Order ${o.order_number as string}`,
        memoAr: `تكلفة البضاعة — طلب ${o.order_number as string}`,
        lines: cogsLines,
        now,
      }).created
    )
      entries++;
    // A courier statement that landed BEFORE this sale parked its cash on 2170: now the 1020 debit exists, clear it (once).
    // Never aborts the sale posting for a books fact (house rule M13): a failure is reported on the result.
    let codReceipt: { codReceiptApplied?: number; codReceiptApplyError?: string } = {};
    // `deferCodApply`: the caller replays pre-sale refunds first (they credit 1020) and calls again, so the apply sees the final 1020.
    if (!a.deferCodApply)
      try {
        const applied = applyUnappliedCodReceipts(db, {
          storeId: a.storeId,
          orderId: a.orderId,
          now,
        });
        if (applied.applied > 0) codReceipt = { codReceiptApplied: applied.applied };
      } catch (e) {
        codReceipt = { codReceiptApplyError: e instanceof MoneyError ? e.code : 'UNKNOWN' };
      }
    return { posted: true, entries, ...codReceipt };
  });
}

/** A parked courier receipt (2170) of one order that its open 1020 balance can now absorb. */
interface CodReceiptPlan {
  orderId: string;
  /** what 2170 still holds for this order's (non-duplicate) remittance lines */
  unapplied: number;
  /** what 1020 still holds open for this order (sale debit minus credits, remittance credits included) */
  open: number;
  /** min(unapplied, open): what applying moves now */
  apply: number;
  parts: Array<{ remittanceId: string; amount: number }>;
}

/**
 * Read-only plan of DR 2170 / CR 1020 for one order (the single source of the amounts, used by the apply and the detector).
 * `null` = nothing to apply: the order is not a live paid COD order, its sale entry is not posted yet (the 1020 debit does not
 * exist, so there is nothing to clear; `postOrderSaleJournal` calls this again right after it posts), it has no parked
 * receipt, or the accounts are missing. Suspected-duplicate lines (S3-O7) are never applied: their cash was not proven
 * collected, they stay on 2170 for the merchant's review. Every read is store-scoped; reversed entries net out because their
 * mirror lines keep the references.
 */
export function planCodReceiptApplication(
  db: SyncSql,
  storeId: string,
  orderId: string
): CodReceiptPlan | null {
  const o = db.all(
    'SELECT id, status, payment_status FROM orders WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
    [orderId, storeId]
  )[0];
  if (!o || o.payment_status !== 'paid' || o.status === 'cancelled' || o.status === 'refunded')
    return null;
  const rems = db.all(
    `SELECT r.id FROM cod_remittances r JOIN shipments s ON s.id = r.shipment_id AND s.store_id = ?1
      WHERE r.store_id = ?1 AND s.order_id = ?2 AND r.source NOT LIKE '%:suspected_duplicate' AND r.source NOT LIKE '%:undone' ORDER BY r.remitted_at, r.rowid`,
    [storeId, orderId]
  );
  if (rems.length === 0) return null;
  const acc = (code: string) =>
    db.all('SELECT id FROM accounts WHERE store_id = ? AND code = ?', [storeId, code])[0]?.id as
      | string
      | undefined;
  const a1020 = acc('1020');
  const a2170 = acc('2170');
  if (!a1020 || !a2170) return null;
  const pay = db.all(
    "SELECT provider FROM payments WHERE order_id = ? AND status = 'completed' ORDER BY created_at LIMIT 1",
    [orderId]
  )[0];
  if (PROVIDER_TO_CASH_CODE[(pay?.provider as string | undefined) ?? 'cod'] !== '1020') return null;
  // the sale that stands: the sale itself, or its correction when a part refund reversed it whole
  const standing = standingSale(db, storeId, orderId);
  if (
    !standing ||
    !db.all("SELECT 1 FROM journal_entries WHERE id = ? AND status = 'posted'", [standing.id])[0]
  )
    return null;
  // the same two sums `openCodReceivable` (payouts-journals.ts) takes: the order's own 1020 lines + its remittance 1020 lines
  const own = db.all(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
      WHERE l.account_id = ?3 AND l.ref_table = 'orders' AND l.ref_id = ?2`,
    [storeId, orderId, a1020]
  )[0].s as number;
  const remitted = db.all(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS s FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
       JOIN cod_remittances r ON r.id = l.ref_id AND r.store_id = ?1
       JOIN shipments s ON s.id = r.shipment_id AND s.store_id = ?1
      WHERE l.ref_table = 'cod_remittances' AND l.account_id = ?3 AND s.order_id = ?2`,
    [storeId, orderId, a1020]
  )[0].s as number;
  const open = Math.max(own + remitted, 0);
  if (open === 0) return null;
  let room = open;
  let unapplied = 0;
  const parts: Array<{ remittanceId: string; amount: number }> = [];
  for (const r of rems) {
    const parked = db.all(
      `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
        WHERE l.account_id = ?3 AND l.ref_table = 'cod_remittances' AND l.ref_id = ?2`,
      [storeId, r.id, a2170]
    )[0].s as number;
    if (parked <= 0) continue;
    unapplied += parked;
    const amount = Math.min(parked, room);
    room -= amount;
    if (amount > 0) parts.push({ remittanceId: r.id as string, amount });
  }
  const apply = parts.reduce((x, p) => x + p.amount, 0);
  return apply > 0 ? { orderId, unapplied, open, apply, parts } : null;
}

/**
 * Clear a courier receipt that was parked on 2170 (statement imported before the order was paid) against the order's 1020
 * debit: ONE balanced entry `DR 2170 / CR 1020` for min(parked for this order, open on 1020 for this order), lines tied to
 * the remittance rows, so neither account is driven past zero for the order and the rest stays visible on 2170. Idempotent: the
 * amounts are recomputed from the ledger, so a second call finds nothing; the entry key (`cod_apply:<order>:<n>`) is the
 * guard for a replay of the same state. Called from every path that makes a COD sale visible to the ledger
 * (`postOrderSaleJournal`: delivered, mark-paid single and bulk, the repair job) and from a statement re-import.
 * Does not throw for an unapplicable state; a store with accounting off posts nothing.
 */
export function applyUnappliedCodReceipts(
  db: SyncSql,
  a: { storeId: string; orderId: string; now?: number }
): { applied: number; entryNumber?: string } {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
      a.storeId,
    ])[0];
    if (!cfg || !cfg.accounting_enabled) return { applied: 0 };
    const plan = planCodReceiptApplication(db, a.storeId, a.orderId);
    if (!plan) return { applied: 0 };
    const a1020 = systemAccountId(db, a.storeId, '1020');
    const a2170 = systemAccountId(db, a.storeId, '2170');
    const n = db.all(
      "SELECT COUNT(*) AS n FROM journal_entries WHERE store_id = ?1 AND source = 'cod_remittance' AND substr(source_id, 1, length(?2)) = ?2",
      [a.storeId, `cod_apply:${a.orderId}:`]
    )[0].n as number;
    const lines: JournalLine[] = [];
    for (const p of plan.parts)
      lines.push(
        {
          accountId: a2170,
          debit: p.amount,
          credit: 0,
          lineMemo: 'Courier receipt applied to the delivered COD order',
          refTable: 'cod_remittances',
          refId: p.remittanceId,
        },
        {
          accountId: a1020,
          debit: 0,
          credit: p.amount,
          lineMemo: 'COD cash received through the courier statement',
          refTable: 'cod_remittances',
          refId: p.remittanceId,
        }
      );
    const r = postEntry(db, {
      storeId: a.storeId,
      source: 'cod_remittance',
      sourceId: `cod_apply:${a.orderId}:${n + 1}`,
      memo: `COD receipt applied — order ${a.orderId}`,
      memoAr: 'ربط مبلغ محصّل من شركة الشحن بطلب الدفع عند الاستلام',
      lines,
      now,
    });
    return { applied: r.created ? plan.apply : 0, entryNumber: r.entry.entryNumber };
  });
}

/**
 * Reconcile for a lost post-payment fan-out (the `order/created` enqueue is best-effort at every paid path: card webhook,
 * Mark paid, COD paid on delivery, COD paid by courier statement). Finds the store's orders that were PAID inside
 * `[paidAfterMs, paidBeforeMs)` and still have NO sale entry, and posts it with `postOrderSaleJournal` (idempotent on
 * `(store_id, source, source_id)`, so a fan-out that lands at the same time posts nothing twice).
 *
 * "Paid at" is the latest completed payment's `paid_at` (COD is paid days after the order is created); an order paid with
 * no payment row (store credit only) uses its `created_at`. Zero-total orders book nothing, so they are never candidates
 * (else they would be "repaired" every tick). Cancelled / refunded orders and stores without accounting are skipped, as
 * `postOrderSaleJournal` would skip them. Each order posts in its own transaction: one failing order (a missing system
 * account) is reported and never blocks the rest.
 */
export function repairMissingSaleJournals(
  db: SyncSql,
  a: { storeId: string; paidAfterMs: number; paidBeforeMs: number; take: number; now?: number }
): {
  repaired: Array<{ orderId: string; orderNumber: string; entries: number }>;
  failed: Array<{ orderId: string; orderNumber: string; error: string }>;
  /** the sale posted but the parked courier receipt could not be applied (the receipt stays on 2170) */
  applyFailed?: Array<{ orderId: string; orderNumber: string; error: string }>;
} {
  const repaired: Array<{ orderId: string; orderNumber: string; entries: number }> = [];
  const failed: Array<{ orderId: string; orderNumber: string; error: string }> = [];
  const applyFailed: Array<{ orderId: string; orderNumber: string; error: string }> = [];
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    a.storeId,
  ])[0];
  if (!cfg || !cfg.accounting_enabled) return { repaired, failed };
  const candidates = db.all(
    `WITH cand AS (
        SELECT order_id AS id FROM payments
         WHERE status = 'completed' AND paid_at >= ?2 AND paid_at < ?3
        UNION
        SELECT id FROM orders WHERE store_id = ?1 AND created_at >= ?2 AND created_at < ?3
     )
     SELECT o.id, o.order_number,
            COALESCE((SELECT MAX(p.paid_at) FROM payments p WHERE p.order_id = o.id AND p.status = 'completed'),
                     o.created_at) AS paid_at
       FROM cand JOIN orders o ON o.id = cand.id
      WHERE o.store_id = ?1 AND o.deleted_at IS NULL AND o.payment_status = 'paid'
        AND o.status NOT IN ('cancelled', 'refunded') AND o.total > 0
        AND NOT EXISTS (SELECT 1 FROM journal_entries e
                         WHERE e.store_id = o.store_id AND e.source = 'order' AND e.source_id = o.id)
        AND COALESCE((SELECT MAX(p.paid_at) FROM payments p WHERE p.order_id = o.id AND p.status = 'completed'),
                     o.created_at) < ?3
      ORDER BY paid_at, o.id
      LIMIT ?4`,
    [a.storeId, a.paidAfterMs, a.paidBeforeMs, a.take]
  );
  for (const c of candidates) {
    const orderId = c.id as string;
    const orderNumber = c.order_number as string;
    try {
      // Same order as the live job and the backfill: the sale, then the refunds made before it existed (their journals were
      // skipped, and they credit 1020), then the parked courier receipt against what 1020 still holds. ONE transaction: once the
      // sale exists this repair no longer finds the order, so a refund that cannot be booked rolls the sale back with it
      // (reported in `failed`, tried again next tick) instead of leaving the sale overstated for good.
      const r = db.transactionSync(() => {
        const sale = postOrderSaleJournal(db, {
          storeId: a.storeId,
          orderId,
          now: a.now,
          deferCodApply: true,
        });
        if (!sale.posted) return sale;
        replayRefundJournals(db, { storeId: a.storeId, orderId, now: a.now });
        const applied = postOrderSaleJournal(db, { storeId: a.storeId, orderId, now: a.now });
        return { ...sale, codReceiptApplyError: applied.codReceiptApplyError };
      });
      if (r.posted && r.entries > 0) repaired.push({ orderId, orderNumber, entries: r.entries });
      // the sale posted but the parked courier receipt could not be applied: reported, not swallowed
      if (r.codReceiptApplyError)
        applyFailed.push({ orderId, orderNumber, error: r.codReceiptApplyError });
    } catch (err) {
      failed.push({
        orderId,
        orderNumber,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return applyFailed.length > 0 ? { repaired, failed, applyFailed } : { repaired, failed };
}

/**
 * Detection past the repair window (Ruling JOURNAL-RECONCILE-1): how many paid orders, paid before `paidBeforeMs`, still
 * have no sale entry. Same candidate rules as `repairMissingSaleJournals`. Counted only from the store's first journal
 * entry on: orders paid before the books started (accounting turned on later) are not "missing", so they never page.
 * A store with accounting off, or no entry at all, counts 0.
 */
export function countStaleMissingSaleJournals(
  db: SyncSql,
  a: { storeId: string; paidBeforeMs: number }
): number {
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    a.storeId,
  ])[0];
  if (!cfg || !cfg.accounting_enabled) return 0;
  const row = db.all(
    `SELECT COUNT(*) AS n FROM (
       SELECT o.id,
              COALESCE((SELECT MAX(p.paid_at) FROM payments p WHERE p.order_id = o.id AND p.status = 'completed'),
                       o.created_at) AS paid_at
         FROM orders o
        WHERE o.store_id = ?1 AND o.deleted_at IS NULL AND o.payment_status = 'paid'
          AND o.status NOT IN ('cancelled', 'refunded') AND o.total > 0
          AND NOT EXISTS (SELECT 1 FROM journal_entries e
                           WHERE e.store_id = o.store_id AND e.source = 'order' AND e.source_id = o.id)
     ) t
     WHERE t.paid_at < ?2
       AND t.paid_at >= (SELECT MIN(created_at) FROM journal_entries WHERE store_id = ?1)`,
    [a.storeId, a.paidBeforeMs]
  )[0];
  return Number(row?.n ?? 0);
}

/** Debits of the posted correcting entry of an order (`<orderId>:correction`, see `correctRefundExcess`); 0 when none. */
function correctionTotal(db: SyncSql, storeId: string, orderId: string): number {
  return Number(
    db.all(
      `SELECT COALESCE(SUM(l.debit), 0) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.store_id = ?1 AND e.status = 'posted' AND e.source = 'order' AND e.source_id = ?2`,
      [storeId, `${orderId}:correction`]
    )[0]?.s ?? 0
  );
}

/**
 * What the sale still has booked for refunds, in piastres: the sale entry's total debits (the order total as booked) minus
 * the debits of every refund entry already posted against it (`<orderId>:partial:*`, COGS adjustments excluded). This is
 * THE refund-reversal invariant: no refund journal may take more than this (clamp, record, alert; never abort). 0 when the
 * sale entry is missing or reversed.
 */
export function refundJournalHeadroom(
  db: SyncSql,
  a: { storeId: string; orderId: string }
): { booked: number; journaled: number; headroom: number } {
  const sale = db.all(
    `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
    [a.storeId, a.orderId]
  )[0];
  if (!sale) return { booked: 0, journaled: 0, headroom: 0 };
  const journaled = Number(
    db.all(
      `SELECT COALESCE(SUM(l.debit), 0) AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.store_id = ?1 AND e.status = 'posted' AND e.source = 'order' AND e.source_id LIKE ?2
          AND e.source_id NOT LIKE '%:reversal' AND e.source_id NOT LIKE '%:cogs'`,
      [a.storeId, `${a.orderId}:partial:%`]
    )[0]?.s ?? 0
  );
  // A sale reversed whole for a part refund is RESTORED by its correction entry (`correctRefundExcess` re-posts the sale's lines):
  // the correction is then the sale that stands, and refunds count against it exactly as against a sale never reversed.
  // Reversed with no correction: nothing is left to refund against (0).
  const standing = standingSale(db, a.storeId, a.orderId);
  if (!standing) return { booked: 0, journaled, headroom: 0 };
  const booked = Number(
    db.all('SELECT COALESCE(SUM(debit), 0) AS s FROM journal_lines WHERE entry_id = ?1', [
      standing.id,
    ])[0]?.s ?? 0
  );
  return { booked, journaled, headroom: Math.max(0, booked - journaled) };
}

/** The sale entry that stands for refunds: the sale itself, or its correction when the sale was reversed whole. */
export function standingSale(
  db: SyncSql,
  storeId: string,
  orderId: string
): { id: string; sourceId: string } | null {
  const sale = db.all(
    `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
    [storeId, orderId]
  )[0];
  if (!sale) return null;
  if (sale.status !== 'reversed') return { id: sale.id as string, sourceId: orderId };
  const corr = db.all(
    `SELECT id FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2 AND status = 'posted'`,
    [storeId, `${orderId}:correction`]
  )[0];
  return corr ? { id: corr.id as string, sourceId: `${orderId}:correction` } : null;
}

/**
 * Reduce a balanced entry so its debit total is at most `room` (the refund headroom): the excess comes off the debit lines
 * and the credit lines, last line first, so DR still equals CR. Lines that reach 0 are dropped.
 */
export function clampLinesToRoom(lines: JournalLine[], room: number): JournalLine[] {
  const total = lines.reduce((s, l) => s + l.debit, 0);
  if (total <= room) return lines;
  const out = lines.map(l => ({ ...l }));
  for (const side of ['debit', 'credit'] as const) {
    let excess = total - Math.max(0, room);
    for (let i = out.length - 1; i >= 0 && excess > 0; i--) {
      const cut = Math.min(out[i][side], excess);
      out[i][side] -= cut;
      excess -= cut;
    }
  }
  return out.filter(l => l.debit > 0 || l.credit > 0);
}

/** Pro-rata split of `amount` across `weights` (integers, sums to `amount`; the rounding remainder goes to the first weights). */
function splitPro(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return weights.map(() => 0);
  const parts = weights.map(w => Math.floor((amount * w) / total));
  let left = amount - parts.reduce((s, p) => s + p, 0);
  for (let i = 0; left > 0 && i < parts.length; i++)
    if (weights[i] > 0) {
      parts[i]++;
      left--;
    }
  return parts;
}

/** What the sale credited to each income / tax account (`booked`) and what no refund entry has taken back yet (`left`). */
function saleCredits(
  db: SyncSql,
  storeId: string,
  orderId: string
): { booked: Map<string, number>; left: Map<string, number> } {
  const booked = new Map<string, number>();
  for (const l of db.all(
    `SELECT a.code AS code, SUM(l.credit) AS credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
       JOIN accounts a ON a.id = l.account_id AND a.store_id = e.store_id
      WHERE e.store_id = ?1 AND e.source = 'order' AND e.source_id = ?2 AND l.credit > 0 GROUP BY a.code`,
    [storeId, standingSale(db, storeId, orderId)?.sourceId ?? orderId]
  ))
    booked.set(l.code as string, Number(l.credit));
  const left = new Map(booked);
  for (const l of db.all(
    `SELECT a.code AS code, SUM(l.debit - l.credit) AS s FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
       JOIN accounts a ON a.id = l.account_id AND a.store_id = e.store_id
      WHERE e.store_id = ?1 AND e.source = 'order' AND e.status = 'posted' AND substr(e.source_id, 1, length(?2)) = ?2
        AND e.source_id NOT LIKE '%:cogs' AND e.source_id NOT LIKE '%:reversal' GROUP BY a.code`,
    [storeId, `${orderId}:partial:`]
  ))
    if (left.has(l.code as string))
      left.set(l.code as string, Math.max(0, left.get(l.code as string)! - Number(l.s)));
  return { booked, left };
}

/**
 * The VAT a refund of `amount` takes back, as its document states it (fiscal.ts issueRefundDocument): the sale's VAT pro rata to
 * the amount, and the refund that uses up the sale takes exactly what is left. Shipping is in the VAT base, so a return that
 * keeps the shipping keeps the shipping's VAT on 2100.
 */
export function refundVat(
  db: SyncSql,
  a: { storeId: string; orderId: string; amount: number }
): number {
  const { booked, left } = saleCredits(db, a.storeId, a.orderId);
  const h = refundJournalHeadroom(db, a);
  const vatLeft = left.get('2100') ?? 0;
  if (a.amount <= 0 || h.booked <= 0) return 0;
  if (a.amount >= h.headroom) return Math.min(a.amount, vatLeft);
  return Math.min(vatLeft, mulDivRound(a.amount, booked.get('2100') ?? 0, h.booked));
}

/**
 * The debit side of a goods refund of `amount`: its VAT, then the item revenue still booked, then the shipping income. The sale
 * takes all VAT off the item revenue, the shipping's too, so returning every line reaches 4010 by just that VAT.
 */
export function refundDebitLines(
  db: SyncSql,
  a: { storeId: string; orderId: string; amount: number; revenueMemo: string }
): JournalLine[] {
  const { left } = saleCredits(db, a.storeId, a.orderId);
  const vat = refundVat(db, a);
  const sales = Math.min(a.amount - vat, left.get('4000') ?? 0);
  const shipping = Math.min(a.amount - vat - sales, left.get('4010') ?? 0);
  const codFee = Math.min(a.amount - vat - sales - shipping, left.get('4020') ?? 0);
  // nothing booked is left for the rest (an entry written under older rules): it is still a sales return
  const rest = a.amount - vat - sales - shipping - codFee;
  return (
    [
      ['4000', sales + rest, a.revenueMemo],
      ['2100', vat, 'Tax reversed (pro-rata)'],
      ['4010', shipping, 'Shipping income reversed'],
      ['4020', codFee, 'COD fee income reversed'],
    ] as const
  )
    .filter(([, debit]) => debit > 0)
    .map(([code, debit, lineMemo]) => ({
      accountId: systemAccountId(db, a.storeId, code),
      debit,
      credit: 0,
      lineMemo,
      refTable: 'orders',
      refId: a.orderId,
    }));
}

/** Every unit of the order came back through completed returns. */
export function everyUnitReturned(db: SyncSql, storeId: string, orderId: string): boolean {
  const r = db.all(
    `SELECT COUNT(*) AS lines, COALESCE(SUM(oi.quantity > COALESCE((SELECT SUM(ri.quantity) FROM return_items ri JOIN returns r ON r.id = ri.return_id
              WHERE ri.order_item_id = oi.id AND r.store_id = ?2 AND r.status = 'completed' AND r.type IN ('return', 'refund')), 0)), 0) AS still_out
       FROM order_items oi WHERE oi.order_id = ?1`,
    [orderId, storeId]
  )[0];
  return Number(r?.lines ?? 0) > 0 && Number(r?.still_out ?? 0) === 0;
}

/** The sale entry's own cash account: its first debit that is not the customer wallet (undefined: paid from the wallet only). */
function saleCashAccount(db: SyncSql, storeId: string, saleId: string): string | undefined {
  return db.all(
    `SELECT l.account_id AS id FROM journal_lines l JOIN accounts a ON a.id = l.account_id AND a.store_id = ?1
      WHERE l.entry_id = ?2 AND l.debit > 0 AND a.code <> '2150' ORDER BY l.rowid LIMIT 1`,
    [storeId, saleId]
  )[0]?.id as string | undefined;
}

/**
 * The account the cash / card leg of a refund is paid out of: the account of the REFUND METHOD the merchant used, not the sale's.
 *  - `cash`: the physical-cash account (1020), whatever the order was paid with: cash handed over leaves the cash account, never
 *    the card clearing account of a card sale (which would stay overstated while cash never went down);
 *  - `bank_transfer`: the bank account (1030);
 *  - the provider methods (`original`, `gateway`, `original_payment`), `manual` (record only: the instrument is unknown) and any
 *    other / unknown method: the sale's own tender account; for an order paid ONLY from the customer wallet (no cash tender on
 *    the sale) the cash account of the order's payment method. Never the wallet account 2150: a refund paid out in cash must not
 *    credit the wallet liability (the books would say the customer holds credit they were just paid).
 * The store-credit and wallet legs are separate lines (2160 / 2150) and are not decided here. All refund paths use this one rule.
 */
export function refundCashAccountId(
  db: SyncSql,
  storeId: string,
  orderId: string,
  saleId: string,
  method?: string | null,
  now: number = Date.now()
): string {
  if (method === 'cash') return healableAccountId(db, storeId, '1020', now);
  if (method === 'bank_transfer') return healableAccountId(db, storeId, '1030', now);
  const own = saleCashAccount(db, storeId, saleId);
  if (own) return own;
  const provider =
    (db.all(
      `SELECT provider FROM payments WHERE order_id = ?1 AND status IN ('completed', 'partially_refunded', 'refunded', 'disputed')
          AND COALESCE(json_extract(metadata, '$.cancelReason'), '') <> 'switched_to_cash'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      [orderId]
    )[0]?.provider as string | undefined) ?? 'cod';
  return systemAccountId(db, storeId, PROVIDER_TO_CASH_CODE[provider] ?? '1000');
}

/**
 * A whole-order reversal mirrors the sale, so it gives everything back to the tender the customer PAID with, and undoes the
 * 2150 / 2160 credit of earlier returns with their entries. What was refunded as store credit is still owed to the customer and
 * that cash never left: one correcting entry moves it. The target is the wallet ledger itself (2150 = every wallet row of this
 * order, 2160 = the store credit kept outside the wallet), compared with what the order's entries hold, so a replay finds
 * nothing to post. Keyed outside `<order>:partial:`: it is no refund of its own and a replayed reversal must not undo it.
 * REFUND-AFTER-DISCARD-1217: the same for money handed back in cash (1020) or by bank transfer (1030) when the sale was paid
 * another way: it left that account, not the one the customer paid into (the rule of `refundCashAccountId`).
 */
export function settleRefundTender(
  db: SyncSql,
  a: { storeId: string; orderId: string; now: number }
): void {
  const { storeId, orderId, now } = a;
  const sale = db.all(
    `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
    [storeId, orderId]
  )[0];
  // a corrected sale stands again (`standingSale`): its refunds are booked one by one, each on its own account
  if (!sale || sale.status !== 'reversed' || standingSale(db, storeId, orderId)) return;
  const held = (code: string): number =>
    Number(
      db.all(
        `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS s FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
           JOIN accounts a ON a.id = l.account_id AND a.store_id = ?1
          WHERE e.store_id = ?1 AND e.source = 'order' AND a.code = ?4
            AND (e.source_id = ?2 OR substr(e.source_id, 1, length(?3)) = ?3)`,
        [storeId, orderId, `${orderId}:`, code]
      )[0]?.s ?? 0
    );
  const wallet =
    Number(
      db.all(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM wallet_transactions
          WHERE store_id = ?1 AND order_id = ?2 AND type IN ('order_payment', 'order_payment_reversal', 'refund_credit')`,
        [storeId, orderId]
      )[0]?.s ?? 0
    ) - held('2150');
  const credit = offWalletStoreCredit(db, storeId, orderId) - held('2160');
  const own = refundCashAccountId(db, storeId, orderId, sale.id as string, null, now);
  const ownCode = db.all('SELECT code FROM accounts WHERE id = ?1 AND store_id = ?2', [
    own,
    storeId,
  ])[0]?.code;
  const cash =
    ownCode === '1020' ? 0 : paidBackOutside(db, storeId, orderId, 'cash') - held('1020');
  const bank =
    ownCode === '1030' ? 0 : paidBackOutside(db, storeId, orderId, 'bank_transfer') - held('1030');
  if (wallet === 0 && credit === 0 && cash === 0 && bank === 0) return;
  const prefix = `${orderId}:refund-tender:`;
  const n = Number(
    db.all(
      `SELECT COUNT(*) AS n FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND substr(source_id, 1, length(?2)) = ?2`,
      [storeId, prefix]
    )[0]?.n ?? 0
  );
  const outside = cash !== 0 || bank !== 0;
  const line = (accountId: string, toCredit: number): JournalLine => ({
    accountId,
    debit: Math.max(0, -toCredit),
    credit: Math.max(0, toCredit),
    lineMemo: outside
      ? 'Refunded another way than the order was paid'
      : 'Refunded as store credit, not in cash',
    refTable: 'orders',
    refId: orderId,
  });
  const lines: JournalLine[] = [];
  if (wallet !== 0) lines.push(line(healableAccountId(db, storeId, '2150', now), wallet));
  if (credit !== 0) lines.push(line(healableAccountId(db, storeId, '2160', now), credit));
  if (cash !== 0) lines.push(line(healableAccountId(db, storeId, '1020', now), cash));
  if (bank !== 0) lines.push(line(healableAccountId(db, storeId, '1030', now), bank));
  const rest = wallet + credit + cash + bank;
  if (rest !== 0) lines.push(line(own, -rest));
  postEntry(db, {
    storeId,
    source: 'order',
    sourceId: `${prefix}${n + 1}`,
    memo: outside
      ? 'Refund tender: paid back another way than the order was paid'
      : 'Refund tender: store credit owed to the customer',
    memoAr: outside
      ? 'تصحيح طريقة الاسترداد: الفلوس رجعت بطريقة غير طريقة الدفع'
      : 'تصحيح طريقة الاسترداد: رصيد متجر مستحق للعميل',
    lines,
    now,
  });
}

/**
 * REFUND-AFTER-DISCARD-1217. A whole-order reversal takes the sale's whole cost back into inventory value, also the cost of units
 * a return brought back and the merchant threw away. One entry books that cost out again (DR 5000 / CR 1200): what comes back is
 * the cost of the units that came back to stock. Keyed `<order>:write-off:<n>`, outside `<order>:partial:` (a replayed reversal
 * must not undo it), and only the difference from earlier write-offs is posted, so a replay posts nothing. Never more than the
 * sale booked as cost: a surplus is clamped and alerted, never thrown.
 */
function settleDiscardedCost(
  db: SyncSql,
  a: { storeId: string; orderId: string; now: number }
): void {
  const { storeId, orderId, now } = a;
  const discarded = discardedByItem(db, storeId, orderId);
  if (discarded.size === 0) return;
  const cost5000 = (where: string, p: unknown[]) =>
    db.all(
      `SELECT COUNT(DISTINCT e.id) AS entries, COALESCE(SUM(l.debit - l.credit), 0) AS s
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
         JOIN accounts a ON a.id = l.account_id AND a.store_id = ?1
        WHERE e.store_id = ?1 AND e.source = 'order' AND a.code = '5000' AND ${where}`,
      [storeId, ...p]
    )[0];
  // no cost entry, or one that still stands: nothing was taken back, so there is nothing to write off
  const booked = Number(
    cost5000(`e.source_id = ?2 AND e.status = 'reversed'`, [`${orderId}:cogs`])?.s ?? 0
  );
  if (booked <= 0) return;
  const wanted = db
    .all('SELECT id, quantity, cost_price FROM order_items WHERE order_id = ?1', [orderId])
    .reduce(
      (s, i) =>
        s +
        Math.max(0, Number(i.cost_price ?? 0)) *
          Math.min(Number(i.quantity), discarded.get(i.id as string) ?? 0),
      0
    );
  const prefix = `${orderId}:write-off:`;
  const held = cost5000('substr(e.source_id, 1, length(?2)) = ?2', [prefix]);
  const post = Math.min(wanted, booked) - Number(held?.s ?? 0);
  if (post === 0) return;
  if (wanted > booked)
    queueMoneyAlert({
      kind: 'discarded_cost_clamped',
      orderId,
      body: `Order ${orderId}: the goods returned and not restocked cost ${wanted} piastres, but the sale booked only ${booked} as cost, so ${booked} was written off. A person should check the cost of this order.`,
      context: { wanted, booked },
    });
  const line = (code: string, toDebit: number): JournalLine => ({
    accountId: systemAccountId(db, storeId, code),
    debit: Math.max(0, toDebit),
    credit: Math.max(0, -toDebit),
    lineMemo: 'Returned goods not put back on the shelf',
    refTable: 'orders',
    refId: orderId,
  });
  postEntry(db, {
    storeId,
    source: 'order',
    sourceId: `${prefix}${Number(held?.entries ?? 0) + 1}`,
    memo: 'Cost of returned goods that were not restocked',
    memoAr: 'تكلفة بضاعة مرتجعة لم ترجع للمخزون',
    lines: [line('5000', post), line('1200', -post)],
    now,
  });
}

/**
 * A whole-order refund event for an order that is NOT reversed (every line came back, the status did not change). It books each
 * completed return of the order that has no journal entry yet, with ITS OWN refund amount, under the same key the
 * item-level path uses (`<orderId>:partial:<returnId>`), so every refund is booked exactly once whichever event runs first
 * and a refund whose own event is still queued is never counted here (events run concurrently with retries). Each amount
 * is split by `refundDebitLines` (the document's VAT, the item revenue, shipping only for what exceeds them) and
 * clamped to the sale's headroom (record + alert, never abort). Then the COGS comes back once every unit is returned.
 * Refunds that are not returns (provider / dashboard amounts) are booked by their own amount-only event, never here.
 */
function postExactRefundJournal(
  db: SyncSql,
  a: { storeId: string; orderId: string; reason?: string; now: number }
): { reversed: number } {
  const { storeId, orderId, now } = a;
  const sale = db.all(
    `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
    [storeId, orderId]
  )[0];
  // a sale reversed whole and restored by its correction (`correctRefundExcess`) stands again: its refunds book against it
  if (!sale || (sale.status === 'reversed' && !standingSale(db, storeId, orderId)))
    return { reversed: 0 };
  const orderNumber =
    (db.all('SELECT order_number FROM orders WHERE id = ?1 AND store_id = ?2', [
      orderId,
      storeId,
    ])[0]?.order_number as string | undefined) ?? orderId;
  // COGS (and so the whole booking) only when every unit is back: the whole-order stock restore ran for this event
  if (!everyUnitReturned(db, storeId, orderId)) return { reversed: 0 };
  let posted = 0;
  const refunds = db
    .all(
      `SELECT id, refund_amount, refund_method FROM returns
      WHERE store_id = ?1 AND order_id = ?2 AND status = 'completed' AND type IN ('return', 'refund')
      ORDER BY created_at, id`,
      [storeId, orderId]
    )
    .map(r => ({
      id: r.id as string,
      method: (r.refund_method as string | null) ?? null,
      amount: Number(r.refund_amount ?? 0),
      legs: resolveReturnRefundLegs(db, { storeId, orderId, returnId: r.id as string }),
    }));
  // what the order had spent from the customer wallet and the full return gave back: it has no event of its own
  const walletBack = Number(
    db.all(
      `SELECT COALESCE(SUM(amount), 0) AS s FROM wallet_transactions
        WHERE store_id = ?1 AND order_id = ?2 AND type = 'order_payment_reversal' AND amount > 0`,
      [storeId, orderId]
    )[0]?.s ?? 0
  );
  // it belongs to the return of every line, which is then the only one: one refund document, one entry, one VAT figure
  if (walletBack > 0 && refunds.length === 1) {
    const r = refunds[0];
    const paid = r.legs ?? { gateway: r.amount, wallet: 0, storeCredit: 0 };
    refunds[0] = {
      id: r.id,
      method: r.method,
      amount: r.amount + walletBack,
      legs: { ...paid, wallet: paid.wallet + walletBack },
    };
  } else
    refunds.push({
      id: 'wallet-payment',
      method: null,
      amount: walletBack,
      legs: { gateway: 0, wallet: walletBack, storeCredit: 0 },
    });
  for (const { id, amount, legs, method } of refunds) {
    const key = `${orderId}:partial:${id}`;
    // the account of THIS return's refund method (a cash refund of a card sale leaves cash, not the card clearing account)
    const cashAccountId = refundCashAccountId(db, storeId, orderId, sale.id as string, method, now);
    if (amount <= 0) continue;
    if (
      db.all(
        `SELECT 1 FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id IN (?2, ?3) LIMIT 1`,
        [storeId, key, `${key}:cogs`]
      )[0]
    )
      continue;
    const h = refundJournalHeadroom(db, { storeId, orderId });
    const post = Math.min(amount, h.headroom);
    if (post < amount)
      recordClampedRefundJournal(db, {
        storeId,
        orderId,
        wanted: amount,
        posted: post,
        source: `return:${id}`,
        now,
      });
    if (post <= 0) continue;
    const lines = refundDebitLines(db, {
      storeId,
      orderId,
      amount: post,
      revenueMemo: 'Sales return',
    });
    const total = post;
    // where the money went, as the partial-return path books it: the gateway/cash leg to the cash account, a wallet
    // refund to 2150, store credit to 2160 (a return paid as store credit is a liability, not a cash payout)
    const legTotal = legs ? legs.gateway + legs.wallet + legs.storeCredit : 0;
    const parts =
      legs && legTotal > 0
        ? splitPro(total, [legs.gateway, legs.wallet, legs.storeCredit])
        : [total, 0, 0];
    const legMemo = [
      `Order ${orderNumber} refund`,
      `Order ${orderNumber} refund to customer wallet`,
      `Order ${orderNumber} refund as store credit`,
    ];
    const legAccounts = [
      cashAccountId,
      parts[1] > 0 ? healableAccountId(db, storeId, '2150', now) : cashAccountId,
      parts[2] > 0 ? healableAccountId(db, storeId, '2160', now) : cashAccountId,
    ];
    parts.forEach((p, i) => {
      if (p > 0)
        lines.push({
          accountId: legAccounts[i],
          debit: 0,
          credit: p,
          lineMemo: legMemo[i],
          refTable: 'orders',
          refId: orderId,
        });
    });
    if (
      postEntry(db, {
        storeId,
        source: 'order',
        sourceId: key,
        memo: a.reason ?? `Refund — Order ${orderNumber}`,
        memoAr: `استرداد — طلب ${orderNumber}`,
        lines,
        now,
      }).created
    )
      posted++;
  }
  // COGS: net the original COGS entry and its partial adjustments to zero with one balancing entry, so stock already
  // restored by an earlier partial is not restored twice.
  {
    const net = new Map<string, number>();
    for (const l of db.all(
      `SELECT l.account_id, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.store_id = ?1 AND e.status = 'posted' AND e.source = 'order'
          AND (e.source_id = ?2 OR (substr(e.source_id, 1, length(?3)) = ?3 AND substr(e.source_id, -5) = ':cogs'
               AND e.source_id NOT LIKE '%:reversal'))`,
      // no LIKE pattern built from the id: workerd refuses one over 50 bytes and `<uuid>:partial:%:cogs` is 51
      [storeId, `${orderId}:cogs`, `${orderId}:partial:`]
    ))
      net.set(
        l.account_id as string,
        (net.get(l.account_id as string) ?? 0) + Number(l.debit) - Number(l.credit)
      );
    // Units the merchant chose NOT to restock never came back into inventory: their COGS stays expensed (the partial path
    // posts no reversal for them), so the settle must not put their cost back into inventory value either.
    const writtenOff = Number(
      db.all(
        `SELECT COALESCE(SUM(COALESCE(oi.cost_price, 0) * ri.quantity), 0) AS s
           FROM return_items ri JOIN returns r ON r.id = ri.return_id JOIN order_items oi ON oi.id = ri.order_item_id
          WHERE r.store_id = ?1 AND r.order_id = ?2 AND r.status = 'completed' AND r.type IN ('return', 'refund')
            AND ri.condition = 'no_restock'`,
        [storeId, orderId]
      )[0]?.s ?? 0
    );
    if (writtenOff > 0) {
      const code = (c: string) =>
        db.all(`SELECT id FROM accounts WHERE store_id = ?1 AND code = ?2`, [storeId, c])[0]?.id as
          | string
          | undefined;
      const cogsId = code('5000');
      const invId = code('1200');
      if (cogsId && invId) {
        // clamp: never take more off than is still booked (record-and-clamp, never abort)
        const w = Math.min(
          writtenOff,
          Math.max(0, net.get(cogsId) ?? 0),
          Math.max(0, -(net.get(invId) ?? 0))
        );
        net.set(cogsId, (net.get(cogsId) ?? 0) - w);
        net.set(invId, (net.get(invId) ?? 0) + w);
      }
    }
    const lines: JournalLine[] = [];
    for (const [accountId, n] of net)
      if (n !== 0)
        lines.push({
          accountId,
          debit: n < 0 ? -n : 0,
          credit: n > 0 ? n : 0,
          lineMemo: 'COGS reversed (all items returned)',
          refTable: 'orders',
          refId: orderId,
        });
    if (
      lines.length > 0 &&
      postEntry(db, {
        storeId,
        source: 'order',
        sourceId: `${orderId}:partial:settle:cogs`,
        memo: a.reason ?? 'COGS reversal (all items returned)',
        lines,
        now,
      }).created
    )
      posted++;
  }
  return { reversed: posted };
}

/**
 * Reverse the sale, the COGS and any partial-return adjustment entries of an order (postRefundJournal). Idempotent.
 *
 * Whole-order reversal runs for an order that is cancelled / refunded / refunded in full, or one with no refund money
 * recorded (a cancel); credit the customer still holds then goes back on 2150 / 2160 (`settleRefundTender`). An order that
 * still stands after a return of every line posts each return for its own amount and tender (`postExactRefundJournal`), also
 * when the refunds reach the whole total: reversing the whole sale there moved the books by more than the refund and left
 * the later shipping refund nothing to reverse (live defect, ledger 16000 vs refund 10000), counted a card refund the
 * provider could still refuse, and credited cash for a refund paid as store credit.
 */
export function postRefundJournal(
  db: SyncSql,
  a: { storeId: string; orderId: string; reason?: string; now?: number }
): { reversed: number } {
  const now = a.now ?? Date.now();
  return db.transactionSync(() => {
    const o = db.all('SELECT status FROM orders WHERE id = ?1 AND store_id = ?2', [
      a.orderId,
      a.storeId,
    ])[0];
    if (o && o.status !== 'cancelled' && o.status !== 'refunded') {
      const b = refundableBalance(db, a.storeId, a.orderId);
      if (b.refunded > 0 && (b.refunded < b.paid || everyUnitReturned(db, a.storeId, a.orderId)))
        return postExactRefundJournal(db, {
          storeId: a.storeId,
          orderId: a.orderId,
          reason: a.reason,
          now,
        });
    }
    let reversed = 0;
    for (const e of db.all(
      `SELECT id, status FROM journal_entries
        WHERE store_id = ?1 AND source = 'order'
          AND (source_id IN (?2, ?3, ?5) OR (source_id LIKE ?4 AND source_id NOT LIKE '%:reversal'))
        ORDER BY created_at, id`,
      [
        a.storeId,
        a.orderId,
        `${a.orderId}:cogs`,
        `${a.orderId}:partial:%`,
        // a correcting entry re-booked part of the sale: a cancel or full refund after it must take it back too
        `${a.orderId}:correction`,
      ]
    )) {
      if (e.status === 'reversed') continue;
      if (
        reverseEntry(db, {
          storeId: a.storeId,
          entryId: e.id as string,
          reason: a.reason ?? 'refund applied',
          now,
        }).reversed
      )
        reversed++;
    }
    settleRefundTender(db, { storeId: a.storeId, orderId: a.orderId, now });
    settleDiscardedCost(db, { storeId: a.storeId, orderId: a.orderId, now });
    return { reversed };
  });
}

/** Orders scanned per detector run; more than this and the report says `truncated` (the scan never silently stops). */
const EXCESS_SCAN_LIMIT = 2000;

export interface RefundFigures {
  orderId: string;
  saleId: string;
  saleStatus: string;
  /** What the books reversed for the order, net of the sale restored by a correction entry. */
  reversed: number;
  refunded: number;
  excess: number;
}

/**
 * What the books reversed for an order against what its records say was refunded. A reversed sale counts its whole total, a
 * correction entry (`<orderId>:correction`, the sale restored by `correctRefundExcess`) takes that back, and every refund entry
 * counts: so a repaired order reads `reversed == refunded`. Null when the order has no sale entry; THROWS when the refunded
 * balance cannot be read (the caller counts that as unreadable, never as clear).
 */
export function orderRefundFigures(
  db: SyncSql,
  storeId: string,
  orderId: string
): RefundFigures | null {
  const sale = db.all(
    `SELECT id, status FROM journal_entries WHERE store_id = ?1 AND source = 'order' AND source_id = ?2`,
    [storeId, orderId]
  )[0];
  if (!sale) return null;
  const booked = Number(
    db.all('SELECT COALESCE(SUM(debit), 0) AS s FROM journal_lines WHERE entry_id = ?1', [
      sale.id,
    ])[0]?.s ?? 0
  );
  const h = refundJournalHeadroom(db, { storeId, orderId });
  const reversed =
    (sale.status === 'reversed' ? booked : 0) + h.journaled - correctionTotal(db, storeId, orderId);
  const refunded = refundableBalance(db, storeId, orderId).refunded;
  return {
    orderId,
    saleId: sale.id as string,
    saleStatus: sale.status as string,
    reversed,
    refunded,
    excess: reversed - refunded,
  };
}

/** Orders (not cancelled or refunded) that have refund or reversal entries, with their figures; `unreadable` / `truncated` are counted. */
function scanRefundFigures(
  db: SyncSql,
  storeId: string,
  onlyOrderId?: string
): { rows: RefundFigures[]; unreadable: string[]; truncated: boolean } {
  const rows: RefundFigures[] = [];
  const unreadable: string[] = [];
  const candidates = db.all(
    `SELECT o.id FROM orders o
      WHERE o.store_id = ?1 AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
        AND (?2 IS NULL OR o.id = ?2)
        AND EXISTS (SELECT 1 FROM journal_entries e WHERE e.store_id = o.store_id AND e.source = 'order'
                     AND (e.source_id = o.id AND e.status = 'reversed' OR e.source_id LIKE o.id || ':partial:%'
                          OR e.source_id = o.id || ':correction'))
      LIMIT ?3`,
    [storeId, onlyOrderId ?? null, EXCESS_SCAN_LIMIT + 1]
  );
  for (const o of candidates.slice(0, EXCESS_SCAN_LIMIT)) {
    try {
      const f = orderRefundFigures(db, storeId, o.id as string);
      if (f) rows.push(f);
    } catch {
      unreadable.push(o.id as string);
    }
  }
  return { rows, unreadable, truncated: candidates.length > EXCESS_SCAN_LIMIT };
}

/** The orders whose refund entries moved more than the refunds recorded (the repair's own set). */
export function refundExcessOrders(
  db: SyncSql,
  storeId: string,
  onlyOrderId?: string
): RefundFigures[] {
  return scanRefundFigures(db, storeId, onlyOrderId).rows.filter(f => f.excess > 0);
}

/**
 * For an order with refund documents: the 2100 the refund entries took back against the VAT its refund documents state
 * (`fiscal_documents.vat_amount`, matched by `refund_ref` to the entry key). `differs` lists the refunds whose booked VAT is not
 * the document's. Documents with no entry are not counted (a refund the books never saw is the excess/missing detectors' job).
 */
export function refundVatAgainstDocuments(
  db: SyncSql,
  storeId: string,
  orderId: string
): Array<{ refundRef: string; booked: number; document: number }> {
  // one row per refund document that HAS an entry (a refund the books never saw is the excess / missing detectors' job)
  return db
    .all(
      `SELECT d.refund_ref AS ref, d.vat_amount AS doc,
              (SELECT COALESCE(SUM(l.debit), 0) FROM journal_lines l JOIN accounts a ON a.id = l.account_id AND a.code = '2100'
                WHERE l.entry_id = e.id AND a.store_id = ?1) AS booked
         FROM fiscal_documents d JOIN journal_entries e ON e.store_id = ?1 AND e.source = 'order' AND e.status = 'posted'
          AND e.source_id = ?2 || ':partial:' || d.refund_ref
        WHERE d.store_id = ?1 AND d.order_id = ?2 AND d.doc_type IN ('credit_note', 'refund_receipt')`,
      [storeId, orderId]
    )
    .filter(r => Number(r.booked) !== Number(r.doc ?? 0))
    .map(r => ({
      refundRef: r.ref as string,
      booked: Number(r.booked),
      document: Number(r.doc ?? 0),
    }));
}

/**
 * Detection (daily reconcile): refunds the books and the records disagree about. Per order, not in total only:
 *  - `orders` / `sample`: the books reversed MORE than the refunds recorded (the whole-sale reversal of a part refund, live defect
 *    QA store JE-2026-000031), or LESS (a corrected order whose later refund no entry took back);
 *  - `vatDiffers`: a CORRECTED order whose refund entries took another VAT than its refund documents state;
 *  - `unreadable`: orders the check could not read (never counted as clear); `truncated`: more orders than the scan limit.
 */
export function countRefundJournalExcess(
  db: SyncSql,
  storeId: string
): {
  orders: number;
  sample: string[];
  vatDiffers: string[];
  unreadable: string[];
  truncated: boolean;
} {
  const scan = scanRefundFigures(db, storeId);
  const ids: string[] = [];
  const vatDiffers: string[] = [];
  const unreadable = [...scan.unreadable];
  for (const f of scan.rows) {
    const corrected = correctionTotal(db, storeId, f.orderId) > 0;
    if (f.excess > 0 || (corrected && f.excess < 0)) ids.push(f.orderId);
    if (corrected) {
      try {
        if (refundVatAgainstDocuments(db, storeId, f.orderId).length > 0)
          vatDiffers.push(f.orderId);
      } catch {
        unreadable.push(f.orderId);
      }
    }
  }
  return {
    orders: ids.length + vatDiffers.filter(o => !ids.includes(o)).length,
    sample: [...ids, ...vatDiffers.filter(o => !ids.includes(o))].slice(0, 20),
    vatDiffers: vatDiffers.slice(0, 20),
    unreadable: unreadable.slice(0, 20),
    truncated: scan.truncated,
  };
}

/**
 * Detection (daily reconcile, the merchant's needs-attention flag, and the repair's own set): MISSING refund journals. A completed
 * cash / bank / manual refund return of an order that still stands (not cancelled or refunded, sale entry posted), or ANY completed
 * return of such an order whose every unit is back (the whole-order op books each of them), must have its
 * `<orderId>:partial:<returnId>` entry (or the `:cogs` variant); one without it is money refunded and never booked (live defect,
 * the refund entry was rolled back).
 * Returns finished inside `graceMs` are skipped: their refund event may still be queued. Excess is counted separately.
 */
export function countRefundJournalMissing(
  db: SyncSql,
  storeId: string,
  graceMs = 3_600_000,
  now = Date.now()
): { returns: number; sample: string[] } {
  // The set the repair books (apps/api refund-journal-repair.ts): a manual return, or ANY return of an order with every unit
  // back (the whole-order op books each unbooked return whatever its method). The merchant's flag, the daily reconcile and the
  // repair count this one set. The method test is made per order in code (`everyUnitReturned`), the rest in SQL.
  const wholeOrder = new Map<string, boolean>();
  const rows = db
    .all(
      `SELECT r.order_id AS order_id, r.id AS id, r.refund_method AS method FROM returns r JOIN orders o ON o.id = r.order_id
      WHERE r.store_id = ?1 AND r.status = 'completed' AND r.type IN ('return', 'refund') AND r.refund_amount > 0
        AND r.updated_at <= ?2
        AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
        AND EXISTS (SELECT 1 FROM journal_entries s WHERE s.store_id = r.store_id AND s.source = 'order'
                     AND s.source_id IN (r.order_id, r.order_id || ':correction') AND s.status = 'posted')
        AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.store_id = r.store_id AND e.source = 'order'
                         AND e.source_id IN (r.order_id || ':partial:' || r.id, r.order_id || ':partial:' || r.id || ':cogs'))
      ORDER BY r.updated_at LIMIT 5000`,
      [storeId, now - graceMs]
    )
    .filter(r => {
      if ((MANUAL_RETURN_METHODS as readonly string[]).includes(String(r.method))) return true;
      const oid = r.order_id as string;
      if (!wholeOrder.has(oid)) wholeOrder.set(oid, everyUnitReturned(db, storeId, oid));
      return wholeOrder.get(oid) === true;
    })
    .slice(0, 2000);
  return {
    returns: rows.length,
    sample: rows.slice(0, 20).map(r => `${r.order_id as string}:partial:${r.id as string}`),
  };
}

/**
 * Detection only (daily reconcile, register row 3322): store credit given on an order that still stands and never booked. A
 * completed store-credit return, or store credit given outside a return, with no `<orderId>:partial:<key>` entry. Counted apart
 * from `countRefundJournalMissing`: the repair tool books the returns counted here too (#1606), but not the store credit given
 * outside a return, which a person has to check. A return of an order whose every unit is back is in that set already, so it is left out here.
 */
export function countStoreCreditJournalMissing(
  db: SyncSql,
  storeId: string,
  graceMs = 3_600_000,
  now = Date.now()
): { refunds: number; sample: string[] } {
  const rows = db
    .all(
      `WITH given AS (
         SELECT r.order_id AS order_id, r.id AS key, 1 AS is_return FROM returns r
          WHERE r.store_id = ?1 AND r.status = 'completed' AND r.type IN ('return', 'refund') AND r.refund_method = 'store_credit'
            AND r.refund_amount > 0 AND r.updated_at <= ?2
         UNION ALL
         SELECT w.order_id, substr(w.idempotency_key, 15), 0 FROM wallet_transactions w
          WHERE w.store_id = ?1 AND w.type = 'refund_credit' AND w.amount > 0 AND w.return_id IS NULL AND w.order_id IS NOT NULL
            AND substr(w.idempotency_key, 1, 14) = 'return-credit:' AND w.created_at <= ?2
            AND NOT EXISTS (SELECT 1 FROM returns r WHERE r.store_id = ?1 AND r.id = substr(w.idempotency_key, 15)))
       SELECT g.order_id AS order_id, g.key AS key, g.is_return AS is_return FROM given g JOIN orders o ON o.id = g.order_id
        WHERE o.store_id = ?1 AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'refunded')
          AND EXISTS (SELECT 1 FROM journal_entries s WHERE s.store_id = ?1 AND s.source = 'order'
                       AND s.source_id IN (g.order_id, g.order_id || ':correction') AND s.status = 'posted')
          AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.store_id = ?1 AND e.source = 'order'
                           AND e.source_id = g.order_id || ':partial:' || g.key)
        ORDER BY g.order_id, g.key LIMIT 2000`,
      [storeId, now - graceMs]
    )
    .filter(r => !r.is_return || !everyUnitReturned(db, storeId, r.order_id as string));
  return {
    refunds: rows.length,
    sample: rows.slice(0, 20).map(r => `${r.order_id as string}:partial:${r.key as string}`),
  };
}

/**
 * Detection (daily reconcile): refunds whose loyalty clawback never ran. A completed refund return of an order that earned
 * points (and is big enough to take back at least 1 point) with no `refund-revoke:<earnId>` / `:p:<key>` adjust row.
 * Prefix compare by substr, never a LIKE built from the id (workerd refuses a pattern over 50 bytes).
 */
export function countRefundLoyaltyMissing(
  db: SyncSql,
  storeId: string,
  graceMs = 3_600_000,
  now = Date.now()
): { orders: number; sample: string[] } {
  const rows = db.all(
    `SELECT DISTINCT r.order_id AS order_id FROM returns r JOIN orders o ON o.id = r.order_id
       JOIN loyalty_transactions t ON t.store_id = r.store_id AND t.order_id = r.order_id AND t.type = 'earn_purchase' AND t.points > 0
      WHERE r.store_id = ?1 AND r.status = 'completed' AND r.type IN ('return', 'refund') AND r.refund_amount > 0
        AND r.updated_at <= ?2 AND o.deleted_at IS NULL AND o.total > 0 AND r.refund_amount * t.points >= o.total
        AND NOT EXISTS (SELECT 1 FROM loyalty_transactions a WHERE a.store_id = r.store_id AND a.order_id = r.order_id
                         AND a.type = 'adjust' AND a.points < 0
                         AND substr(a.description, 1, length('refund-revoke:' || t.id)) = 'refund-revoke:' || t.id)
      ORDER BY r.updated_at LIMIT 2000`,
    [storeId, now - graceMs]
  );
  return { orders: rows.length, sample: rows.slice(0, 20).map(r => r.order_id as string) };
}

export interface TrialBalanceRow {
  code: string;
  debit: number;
  credit: number;
}
/** Per-account debit / credit totals over the POSTED lines (a reversed entry and its mirror both count: they net to zero). */
export function trialBalance(
  db: SyncSql,
  storeId: string
): { rows: TrialBalanceRow[]; debit: number; credit: number; balanced: boolean } {
  const rows = db
    .all(
      `SELECT a.code AS code, COALESCE(SUM(l.debit), 0) AS debit, COALESCE(SUM(l.credit), 0) AS credit
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id AND e.store_id = ?1
         JOIN accounts a ON a.id = l.account_id AND a.store_id = ?1
        GROUP BY a.code ORDER BY a.code`,
      [storeId]
    )
    .map(r => ({ code: r.code as string, debit: r.debit as number, credit: r.credit as number }));
  const debit = rows.reduce((s, r) => s + r.debit, 0);
  const credit = rows.reduce((s, r) => s + r.credit, 0);
  return { rows, debit, credit, balanced: debit === credit };
}

// ---------------------------------------------------------------- wallet movements (Ruling WALLET-GL-1, port of posting/wallet-posting.ts)

/** Chart rows the Postgres twin self-heals from COA_TEMPLATE (`getSystemAccountIdByCode`); the DO keeps only the ones a wallet movement can need. */
const HEALABLE_ACCOUNTS: Record<string, { nameEn: string; nameAr: string; type: string }> = {
  '2150': {
    nameEn: 'Customer Wallet Liability',
    nameAr: 'التزامات رصيد العملاء',
    type: 'liability',
  },
  '2160': { nameEn: 'Store Credit Liability', nameAr: 'التزام رصيد المتجر', type: 'liability' },
  '4100': { nameEn: 'Unused Store Credit', nameAr: 'رصيد متجر غير مستخدم', type: 'revenue' },
  // the COD fee a sale books (Ruling COD-FEE-INCOME-ACCOUNT-1216): a chart that predates it is healed on the first sale that needs it
  '4020': {
    nameEn: 'COD Fee Income',
    nameAr: 'إيرادات رسوم الدفع عند الاستلام',
    type: 'revenue',
  },
  '5950': { nameEn: 'Customer Goodwill', nameAr: 'مجاملة العملاء', type: 'expense' },
  // Courier remittance / gateway payout postings (Ruling PAYOUT-ACCT-1): the names equal COA_TEMPLATE's (a test pins it), and a
  // statement import never aborts because a store's chart lacks one of the accounts it needs.
  '1020': { nameEn: 'Cash COD', nameAr: 'كاش الدفع عند الاستلام', type: 'asset' },
  '1030': { nameEn: 'Bank Main', nameAr: 'بنك رئيسي', type: 'asset' },
  '2170': {
    nameEn: 'Unapplied Settlement Receipts',
    nameAr: 'مبالغ محصلة بانتظار الربط',
    type: 'liability',
  },
  '2180': { nameEn: 'Courier Payable', nameAr: 'مستحقات شركة الشحن', type: 'liability' },
  '5700': { nameEn: 'Courier', nameAr: 'شحن وتوصيل', type: 'expense' },
  '5810': { nameEn: 'Payment Gateway Fees', nameAr: 'رسوم بوابات الدفع', type: 'expense' },
  // a chargeback the merchant accepts as lost (gateway-payouts.ts)
  '5920': { nameEn: 'Write-off', nameAr: 'شطب', type: 'expense' },
};
/** The accounts `healableAccountId` can create (exported for the template-parity test). */
// pq-allow(unused-export): read by the template-parity test (packages/repo/test/do-cod-remittance-journal.test.ts)
export const HEALABLE_ACCOUNT_CODES: Readonly<
  Record<string, { nameEn: string; nameAr: string; type: string }>
> = HEALABLE_ACCOUNTS;

/** The system account `code` of a store, created from the template row when the store's chart lacks it. */
export const healableAccountId = (db: SyncSql, storeId: string, code: string, now: number) =>
  walletAccountId(db, storeId, code, now);

function walletAccountId(db: SyncSql, storeId: string, code: string, now: number): string {
  const h = HEALABLE_ACCOUNTS[code];
  if (h)
    db.run(
      `INSERT INTO accounts (id, store_id, code, name_en, name_ar, type, is_system, is_active, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 1, ?7, ?7) ON CONFLICT (store_id, code) DO NOTHING`,
      [crypto.randomUUID(), storeId, code, h.nameEn, h.nameAr, h.type, now]
    );
  return systemAccountId(db, storeId, code);
}

/**
 * The GL half of one wallet ledger row, called by `applyWalletEntry` in the same section that wrote it. `admin_adjust` /
 * `credit` / `debit` land on 5950 Customer Goodwill, `expire` on 4100 Unused Store Credit, always against 2150; the other
 * types are journaled by the posting that owns them (sale, refund, partial return) and are never booked twice here.
 * Idempotent per wallet row (`source 'manual'`, `sourceId wallet:<id>`); a store with accounting off posts nothing.
 */
export function postWalletMovementJournal(
  db: SyncSql,
  a: { storeId: string; entryId: string; type: string; amount: number; now?: number }
): { posted: boolean } {
  const now = a.now ?? Date.now();
  const kind =
    a.type === 'admin_adjust' || a.type === 'credit' || a.type === 'debit'
      ? 'goodwill'
      : a.type === 'expire'
        ? 'forfeit'
        : null;
  if (!kind || a.amount === 0) return { posted: false };
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    a.storeId,
  ])[0];
  if (!cfg || !cfg.accounting_enabled) return { posted: false };
  const liability = walletAccountId(db, a.storeId, '2150', now);
  const abs = Math.abs(a.amount);
  const ref = { refTable: 'wallet_transactions', refId: a.entryId };
  if (kind === 'goodwill') {
    const expense = walletAccountId(db, a.storeId, '5950', now);
    const issued = a.amount > 0;
    postEntry(db, {
      storeId: a.storeId,
      source: 'manual',
      sourceId: `wallet:${a.entryId}`,
      memo: issued ? 'Store credit issued (goodwill)' : 'Store credit reversed (goodwill)',
      memoAr: issued ? 'رصيد متجر ممنوح (مجاملة)' : 'عكس رصيد متجر ممنوح (مجاملة)',
      lines: [
        { accountId: issued ? expense : liability, debit: abs, credit: 0, ...ref },
        { accountId: issued ? liability : expense, debit: 0, credit: abs, ...ref },
      ],
      now,
    });
    return { posted: true };
  }
  const income = walletAccountId(db, a.storeId, '4100', now);
  postEntry(db, {
    storeId: a.storeId,
    source: 'manual',
    sourceId: `wallet:${a.entryId}`,
    memo: 'Unused store credit written off',
    memoAr: 'رصيد متجر غير مستخدم تم شطبه',
    lines: [
      { accountId: liability, debit: abs, credit: 0, ...ref },
      { accountId: income, debit: 0, credit: abs, ...ref },
    ],
    now,
  });
  return { posted: true };
}
