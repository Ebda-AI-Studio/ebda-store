// The expense, stock-adjustment and purchase-order-receive journals on the StoreDO (INFRA-CF-1, Ruling CF-JOBS-4).
// Ports of apps/api/src/services/accounting/posting/{expense,stock-adjustment,po-receive}-posting.ts: each reads its source
// row, resolves the system accounts and posts through the same idempotent `postEntry` as the sale journal, in ONE section.
// A replay posts nothing (`(store_id, source, source_id)` identifies the entry).
import { MoneyError, type SyncSql } from './sync-sql';
import { postEntry, systemAccountId, type JournalLine } from './ledger';

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > 128)
    throw new MoneyError('BAD_ARGS', what, 400);
  return v;
};
const accountingOn = (db: SyncSql, storeId: string): boolean => {
  const cfg = db.all('SELECT accounting_enabled FROM store_config WHERE store_id = ?', [
    storeId,
  ])[0];
  return Boolean(cfg && cfg.accounting_enabled);
};

type Out = { posted: boolean; skipped?: string };

/** ACCT-AUDIT-3: a journal is dated by its document (an expense's own date, an adjustment's / receipt's post date), never
 *  later than now, so a late-posting job cannot move October's cost into November. Absent date -> now (postEntry's default). */
const docDate = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, Date.now()) : undefined;
};

export function journalExpenseOp(db: SyncSql, storeId: string, a: Record<string, unknown>): Out {
  const id = str(a.expenseId, 'expenseId');
  return db.transactionSync((): Out => {
    const e = db.all(
      'SELECT id, expense_number, status, total, tax_amount, expense_date, expense_account_id, paid_from_account_id FROM expenses WHERE id = ? AND store_id = ?',
      [id, storeId]
    )[0];
    if (!e) return { posted: false, skipped: 'expense_not_found' };
    if (!accountingOn(db, storeId)) return { posted: false, skipped: 'accounting_disabled' };
    if (e.status !== 'posted') return { posted: false, skipped: 'not_posted' };
    const total = e.total as number;
    if (total === 0) return { posted: false, skipped: 'zero_total' };
    const num = e.expense_number as string;
    // ACCT-AUDIT-10: the VAT on a purchase is recoverable, so it goes to Input VAT (1300), not into the expense. A chart that
    // has no 1300 yet (a store not re-seeded) keeps the old gross posting, never a failed job.
    const tax = Math.min(Math.max(Number(e.tax_amount ?? 0), 0), total);
    const inputVat =
      tax > 0
        ? (db.all("SELECT id FROM accounts WHERE store_id = ? AND code = '1300'", [storeId])[0]
            ?.id as string | undefined)
        : undefined;
    const net = inputVat ? total - tax : total;
    const line = (
      accountId: string,
      debit: number,
      credit: number,
      lineMemo: string
    ): JournalLine => ({
      accountId,
      debit,
      credit,
      lineMemo,
      refTable: 'expenses',
      refId: id,
    });
    const r = postEntry(db, {
      storeId,
      source: 'expense',
      sourceId: id,
      postedAt: docDate(e.expense_date),
      memo: `Expense — ${num}`,
      memoAr: `مصروف — ${num}`,
      lines: [
        line(e.expense_account_id as string, net, 0, `Expense — ${num}`),
        ...(inputVat ? [line(inputVat, tax, 0, `Input VAT — ${num}`)] : []),
        line(e.paid_from_account_id as string, 0, total, `Paid — ${num}`),
      ],
    });
    return { posted: r.created };
  });
}

const COUNTERPART_CODE: Record<string, string> = {
  cycle_count: '3000',
  damage: '5900',
  theft: '5910',
  loss: '5900',
  write_off: '5920',
  found: '3000',
  return_to_supplier: '2000',
};

export function journalStockAdjustmentOp(
  db: SyncSql,
  storeId: string,
  a: Record<string, unknown>
): Out {
  const id = str(a.adjustmentId, 'adjustmentId');
  return db.transactionSync((): Out => {
    const adj = db.all(
      'SELECT id, adjustment_number, type, status, total_value_impact, posted_at FROM stock_adjustments WHERE id = ? AND store_id = ?',
      [id, storeId]
    )[0];
    if (!adj) return { posted: false, skipped: 'adjustment_not_found' };
    if (!accountingOn(db, storeId)) return { posted: false, skipped: 'accounting_disabled' };
    if (adj.status !== 'posted') return { posted: false, skipped: 'not_posted' };
    const impact = adj.total_value_impact as number;
    if (impact === 0) return { posted: false, skipped: 'zero_impact' };
    const type = adj.type as string;
    const num = adj.adjustment_number as string;
    const inventory = systemAccountId(db, storeId, '1200');
    const counterpart = systemAccountId(db, storeId, COUNTERPART_CODE[type] ?? '5990');
    const abs = Math.abs(impact);
    const line = (
      accountId: string,
      debit: number,
      credit: number,
      lineMemo: string
    ): JournalLine => ({
      accountId,
      debit,
      credit,
      lineMemo,
      refTable: 'stock_adjustments',
      refId: id,
    });
    const lines =
      impact > 0
        ? [
            line(inventory, abs, 0, `Inventory up — ${num}`),
            line(counterpart, 0, abs, `${type} — ${num}`),
          ]
        : [
            line(counterpart, abs, 0, `${type} — ${num}`),
            line(inventory, 0, abs, `Inventory down — ${num}`),
          ];
    const r = postEntry(db, {
      storeId,
      source: 'stock_adjustment',
      sourceId: id,
      postedAt: docDate(adj.posted_at),
      memo: `Stock adjustment — ${num}`,
      memoAr: `تسوية مخزون — ${num}`,
      lines,
    });
    return { posted: r.created };
  });
}

interface Cleared {
  /** the `backorder_fills` row of this fill; absent on an event queued before fills were recorded */
  fillId?: string;
  backorderLineId: string;
  orderItemId: string;
  qty: number;
  actualUnitCost: number;
  estimateUnitCost: number;
  variance: number;
}

export function journalPoReceiveOp(
  db: SyncSql,
  storeId: string,
  a: Record<string, unknown>
): { posted: boolean; skipped?: string; entries: number } {
  const poId = str(a.poId, 'poId');
  const cleared = Array.isArray(a.clearedBackorders) ? (a.clearedBackorders as Cleared[]) : [];
  return db.transactionSync(() => {
    const po = db.all(
      'SELECT id, po_number, ap_account_id, received_at FROM purchase_orders WHERE id = ? AND store_id = ?',
      [poId, storeId]
    )[0];
    if (!po) return { posted: false, skipped: 'po_not_found', entries: 0 };
    if (!accountingOn(db, storeId))
      return { posted: false, skipped: 'accounting_disabled', entries: 0 };
    const inventory = systemAccountId(db, storeId, '1200');
    const ap = (po.ap_account_id as string | null) ?? systemAccountId(db, storeId, '2000');
    const cogsVariance = systemAccountId(db, storeId, '5010');
    const poNumber = po.po_number as string;
    let entries = 0;

    const received = Number(
      db.all(
        'SELECT COALESCE(SUM(qty_received * unit_cost), 0) AS t FROM purchase_order_items WHERE po_id = ?',
        [poId]
      )[0].t
    );
    const jl = (
      accountId: string,
      debit: number,
      credit: number,
      lineMemo: string,
      refTable: string,
      refId: string
    ): JournalLine => ({ accountId, debit, credit, lineMemo, refTable, refId });
    // ACCT-AUDIT-1: each receive pass posts only the DELTA over what this PO already booked to Inventory (the old single
    // entry keyed `poId` and the per-pass `poId:recv:<cumulative>` entries are both counted), keyed by the cumulative value so
    // a replay finds its own entry and a later pass is never dropped.
    const booked = Number(
      db.all(
        `SELECT COALESCE(SUM(l.debit), 0) AS t FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE e.store_id = ? AND e.source = 'purchase_order' AND e.status = 'posted'
           AND (e.source_id = ? OR e.source_id LIKE ?) AND l.account_id = ? AND l.ref_table = 'purchase_orders' AND l.ref_id = ?`,
        [storeId, poId, `${poId}:recv:%`, inventory, poId]
      )[0].t
    );
    const delta = received - booked;
    if (delta > 0) {
      const r = postEntry(db, {
        storeId,
        source: 'purchase_order',
        sourceId: `${poId}:recv:${received}`,
        postedAt: docDate(po.received_at),
        memo: `PO receive — ${poNumber}`,
        memoAr: `استلام أمر شراء — ${poNumber}`,
        lines: [
          jl(inventory, delta, 0, `Inventory in (PO ${poNumber})`, 'purchase_orders', poId),
          jl(ap, 0, delta, 'AP — supplier', 'purchase_orders', poId),
        ],
      });
      if (r.created) entries++;
    }
    // Row 3903: the sale already booked the estimated cost of EVERY unit, backordered ones too, so a fill books only
    // (actual - estimate) x filled quantity. A unit sold with no cost (estimate 0) gets its full cost this way.
    const postVariance = (
      sourceId: string,
      ref: string,
      variance: number,
      postedAt: number | undefined
    ) => {
      if (!variance) return;
      const amount = Math.abs(variance);
      const memo =
        variance > 0 ? 'COGS variance (actual > estimate)' : 'COGS variance (actual < estimate)';
      const [debit, credit] = variance > 0 ? [cogsVariance, inventory] : [inventory, cogsVariance];
      const r = postEntry(db, {
        storeId,
        source: 'purchase_order',
        sourceId,
        postedAt,
        memo: `Backorder cost difference — ${poNumber}`,
        memoAr: `فرق تكلفة طلب معلق — ${poNumber}`,
        lines: [
          jl(debit, amount, 0, memo, 'backorder_lines', ref),
          jl(credit, 0, amount, memo, 'backorder_lines', ref),
        ],
      });
      if (r.created) entries++;
    };
    // every recorded fill, so the nightly repost (which passes no cleared lines) recovers a lost event
    for (const f of db.all(
      'SELECT id, backorder_line_id, qty, unit_cost, estimate_unit_cost, received_at FROM backorder_fills WHERE store_id = ? AND po_id = ?',
      [storeId, poId]
    ))
      postVariance(
        `bo-var:${f.id as string}`,
        f.backorder_line_id as string,
        ((f.unit_cost as number) - (f.estimate_unit_cost as number)) * (f.qty as number),
        docDate(f.received_at)
      );
    // Events queued before fills were recorded carry no fill id. A line that already has an entry of the old kind
    // (`bo:<line>:cogs`, full cost) is left alone. Two identical in-flight fills of one line would share this key.
    for (const c of cleared) {
      if (c.fillId) continue;
      const old = db.all(
        "SELECT 1 FROM journal_entries WHERE store_id = ? AND source = 'purchase_order' AND source_id = ?",
        [storeId, `bo:${c.backorderLineId}:cogs`]
      )[0];
      if (old) continue;
      postVariance(
        `bo-var:${c.backorderLineId}:${poId}:${c.qty}`,
        c.backorderLineId,
        (c.actualUnitCost - Math.max(c.estimateUnitCost, 0)) * c.qty,
        docDate(po.received_at)
      );
    }
    return { posted: entries > 0, entries };
  });
}

/**
 * ACCT-AUDIT-5: the safety net for a lost posting trigger (a swallowed `inngest.send`, a feature switched off then on). Finds
 * the POSTED expenses and stock adjustments with no journal entry and every PO that has received lines, and runs the same
 * idempotent journal ops over them, so a replay (or a second night) posts nothing. `includeExpenses: false` keeps expenses
 * out for a store whose `accounting.expenses` feature is off. Bounded per run.
 */
export function journalRepostMissingOp(
  db: SyncSql,
  storeId: string,
  a: Record<string, unknown>
): { expenses: number; stockAdjustments: number; purchaseOrders: number } {
  const LIMIT = 200;
  const out = { expenses: 0, stockAdjustments: 0, purchaseOrders: 0 };
  if (a.includeExpenses !== false) {
    const rows = db.all(
      `SELECT x.id FROM expenses x WHERE x.store_id = ? AND x.status = 'posted' AND x.total <> 0
         AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.store_id = x.store_id AND e.source = 'expense' AND e.source_id = x.id)
       ORDER BY x.expense_date LIMIT ${LIMIT}`,
      [storeId]
    );
    for (const r of rows)
      if (journalExpenseOp(db, storeId, { expenseId: r.id }).posted) out.expenses++;
  }
  const adj = db.all(
    `SELECT s.id FROM stock_adjustments s WHERE s.store_id = ? AND s.status = 'posted' AND s.total_value_impact <> 0
       AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.store_id = s.store_id AND e.source = 'stock_adjustment' AND e.source_id = s.id)
     LIMIT ${LIMIT}`,
    [storeId]
  );
  for (const r of adj)
    if (journalStockAdjustmentOp(db, storeId, { adjustmentId: r.id }).posted)
      out.stockAdjustments++;
  const pos = db.all(
    `SELECT p.id FROM purchase_orders p WHERE p.store_id = ?
       AND EXISTS (SELECT 1 FROM purchase_order_items i WHERE i.po_id = p.id AND i.qty_received > 0) LIMIT ${LIMIT * 5}`,
    [storeId]
  );
  for (const r of pos)
    if (journalPoReceiveOp(db, storeId, { poId: r.id }).posted) out.purchaseOrders++;
  return out;
}
