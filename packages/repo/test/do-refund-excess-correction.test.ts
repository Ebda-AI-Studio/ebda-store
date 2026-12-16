// LIVE CASE (money, Amelia, order ORD-TPBNXA-IKWM3): the sale JE-2026-000028 (Cr 4000 100, Cr 4010 60, Dr 1020 160) was
// REVERSED WHOLE by JE-2026-000031 "refund applied" while only 100 was refunded. The daily check lists it, and a manual entry
// does not clear it. This pins the repair (`correctRefundExcess`, money op `journalCorrectExcess`): one `<orderId>:correction`
// entry re-books the 60, dry run writes nothing, a second run writes nothing, the detector subtracts it, and no ledger row is
// edited. Same amounts x100 on the real StoreDO schema (node:sqlite), as do-partial-refund-journal.test.ts.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema } from '../src/do/payments';
import { countRefundJournalExcess, reverseEntry, trialBalance } from '../src/do/ledger';

const DAY = 86_400_000;
const COA: Array<[string, string, string]> = [
  ['1000', 'Cash Online', 'asset'],
  ['1020', 'Cash COD', 'asset'],
  ['1200', 'Inventory', 'asset'],
  ['2100', 'Tax Payable', 'liability'],
  ['2150', 'Wallet', 'liability'],
  ['4000', 'Sales', 'revenue'],
  ['4010', 'Shipping Income', 'revenue'],
  ['4090', 'Sales returns', 'revenue'],
  ['5000', 'COGS', 'expense'],
];

function fixture() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('s1', 1)`);
  x(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', 's1', 'Tee', 'tee', 10000, 5, 'active', 0)`
  );
  x(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', 's1', 'A', 'B', 'cust')`
  );
  x(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES ('o1', 's1', 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, 0, 6000, 16000, 0, '{}', '{}', ?, ?, ?)`,
    Date.now() - DAY,
    Date.now() - DAY,
    Date.now() - 3 * DAY
  );
  x(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 1, 10000, 10000, 0)`
  );
  x(
    `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', 'cod', 'completed', 16000, ?, ?)`,
    Date.now(),
    Date.now()
  );
  for (const [c, n, t] of COA)
    x(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a${c}', 's1', ?, ?, ?, 1)`,
      c,
      n,
      t
    );
  const op = (name: string, args: Record<string, unknown>, key?: string) =>
    runMoneyOp(db, 's1', name, args, key) as any;
  op('journalSale', { orderId: 'o1' });
  const net = (code: string) =>
    q(
      `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
      code
    )[0].n as number;
  const entries = () => q(`SELECT source_id, status FROM journal_entries ORDER BY rowid`);
  /**
   * The Amelia shape: a refund of 10000 is recorded (a return of the only line), the entry that book it is absent, and the
   * WHOLE sale entry was reversed instead (what the old whole-order path did).
   */
  const wholeReversalForPartRefund = (method = 'cash') => {
    const returnId = op('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'wrong size',
      items: [{ orderItemId: 'i1', productId: 'p1', quantity: 1, productName: 'Tee' }],
    }).returnId as string;
    op('returnStatus', { returnId, status: 'approved', userId: 'u1' });
    op('returnStatus', { returnId, status: 'received', userId: 'u1' });
    op('returnClaim', { returnId, refundMethod: method });
    op('returnFinish', { returnId, refundMethod: method, userId: 'u1' });
    // the refund entries the exact path booked are taken away, then the sale is reversed whole
    x(
      `DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_id LIKE 'o1:partial:%')`
    );
    x(`DELETE FROM journal_entries WHERE source_id LIKE 'o1:partial:%'`);
    const sale = q(`SELECT id FROM journal_entries WHERE source_id = 'o1'`)[0].id as string;
    reverseEntry(db, { storeId: 's1', entryId: sale, reason: 'refund applied' });
  };
  return { raw, db, x, q, op, net, entries, wholeReversalForPartRefund };
}

describe('refund excess repair (live case: sale reversed whole for a part refund)', () => {
  it('the detector lists the order; a dry run reports Dr 1020 / Cr 4010 for the excess and writes nothing', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    expect(countRefundJournalExcess(f.db, 's1')).toMatchObject({ orders: 1, sample: ['o1'] });
    const before = f.entries();
    const r = f.op('journalCorrectExcess', {});
    expect(r.corrections).toEqual([
      {
        orderId: 'o1',
        excess: 6000,
        lines: [
          { code: '1020', debit: 6000, credit: 0 },
          { code: '4010', debit: 0, credit: 6000 },
        ],
        posted: false,
        cogsReversed: false,
      },
    ]);
    expect(f.entries()).toEqual(before);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(1);
  });

  it('a real run re-books the shipping, the books match the refund, the detector is clear, and a second run writes nothing', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    const ledgerBefore = f.q(`SELECT id, status FROM journal_entries ORDER BY rowid`);
    const r = f.op('journalCorrectExcess', { dryRun: false });
    expect(r.corrections[0]).toMatchObject({ orderId: 'o1', excess: 6000, posted: true });
    // revenue that stands = the sale 16000 less the 10000 refunded: shipping 6000, no goods revenue
    expect(f.net('4010')).toBe(6000);
    expect(f.net('4000')).toBe(0);
    expect(f.net('1020')).toBe(-6000);
    expect(trialBalance(f.db, 's1').balanced).toBe(true);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(0);
    // the correcting entry is new; no existing entry changed or was removed
    const after = f.q(`SELECT id, status FROM journal_entries ORDER BY rowid`);
    expect(after.slice(0, ledgerBefore.length)).toEqual(ledgerBefore);
    expect(after.length).toBe(ledgerBefore.length + 1);
    expect(f.entries().at(-1)).toEqual({ source_id: 'o1:correction', status: 'posted' });
    // idempotent
    expect(f.op('journalCorrectExcess', { dryRun: false }).corrections).toEqual([]);
    expect(f.entries().length).toBe(ledgerBefore.length + 1);
  });

  it('a cancel after the repair takes the correcting entry back too (no revenue left standing)', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    f.op('journalCorrectExcess', { dryRun: false });
    f.x(`UPDATE orders SET status = 'cancelled'`);
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.net('4010')).toBe(0);
    expect(f.net('4000')).toBe(0);
    expect(trialBalance(f.db, 's1').balanced).toBe(true);
  });

  it('only the sale-reversed shape is corrected: an order whose excess sits in refund entries is reported, not touched', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    // the sale stands, and an entry of the WHOLE 16000 is booked for a refund of 10000: an excess, but not the reversed shape
    f.x(
      `UPDATE journal_entries SET status = 'posted', reversed_by_id = NULL WHERE source_id = 'o1'`
    );
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:big', amount: 16000 });
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(1);
    const r = f.op('journalCorrectExcess', { dryRun: false }).corrections;
    expect(r).toMatchObject([
      { orderId: 'o1', excess: 6000, skipped: 'sale_not_reversed', posted: false },
    ]);
    expect(f.entries().some(e => e.source_id === 'o1:correction')).toBe(false);
  });

  it('the rest is refunded AFTER the repair: it is booked against the correction and the books end at zero', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    f.op('journalCorrectExcess', { dryRun: false });
    // the sale entry is still `reversed`; the correction is what a later refund takes back
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:rest', amount: 6000 });
    f.x(`UPDATE payments SET refunded_amount = 6000 WHERE id = 'pay1'`);
    expect(f.entries().some(e => e.source_id === 'o1:partial:refund:rest')).toBe(true);
    expect(f.net('1020')).toBe(0);
    expect(f.net('4010') + f.net('4090')).toBe(0);
    expect(f.net('4000')).toBe(0);
    expect(trialBalance(f.db, 's1').balanced).toBe(true);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(0);
    // another 6000 takes nothing more than the correction had
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:again', amount: 6000 });
    expect(f.net('1020')).toBe(0);
  });

  it('a refund recorded after the repair that no entry took back is flagged, not silent', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    f.op('journalCorrectExcess', { dryRun: false });
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(0);
    f.x(`UPDATE payments SET refunded_amount = 6000 WHERE id = 'pay1'`);
    expect(countRefundJournalExcess(f.db, 's1')).toMatchObject({ orders: 1, sample: ['o1'] });
  });

  it('a refund paid as STORE CREDIT: the repair also books what is owed to the customer (2160); the cash stays in', () => {
    const f = fixture();
    f.wholeReversalForPartRefund('store_credit');
    const dry = f.op('journalCorrectExcess', {}).corrections[0];
    expect(dry.lines).toEqual(
      expect.arrayContaining([
        { code: '1020', debit: 6000, credit: 0 },
        { code: '4010', debit: 0, credit: 6000 },
        { code: '2160', debit: 0, credit: 10000 },
        { code: '1020', debit: 10000, credit: 0 },
      ])
    );
    f.op('journalCorrectExcess', { dryRun: false });
    // the sale was paid in cash 16000; 10000 of it went back as credit the customer still holds
    expect(f.net('1020')).toBe(-16000);
    expect(f.net('2160')).toBe(10000);
    expect(f.net('4010')).toBe(6000);
    expect(trialBalance(f.db, 's1').balanced).toBe(true);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(0);
    const n = f.entries().length;
    f.op('journalCorrectExcess', { dryRun: false });
    expect(f.entries().length).toBe(n);
  });

  it('a sale paid from the customer wallet is reported, not touched', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    f.x(
      `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit) SELECT 'wl', id, 'a2150', 100, 0 FROM journal_entries WHERE source_id = 'o1'`
    );
    const r = f.op('journalCorrectExcess', { dryRun: false }).corrections;
    expect(r[0]).toMatchObject({ skipped: 'wallet_paid_sale', posted: false });
  });

  it('can be limited to one order', () => {
    const f = fixture();
    f.wholeReversalForPartRefund();
    expect(f.op('journalCorrectExcess', { orderId: 'other' }).corrections).toEqual([]);
    expect(f.op('journalCorrectExcess', { orderId: 'o1' }).corrections).toHaveLength(1);
  });
});

describe('the cause is not live: a part refund never reverses the whole sale', () => {
  it('a refund of 10000 recorded as a plain amount leaves the sale standing and the detector clear', () => {
    const f = fixture();
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:part', amount: 10000 });
    f.x(`UPDATE payments SET refunded_amount = 10000 WHERE id = 'pay1'`);
    f.op('journalRefund', { orderId: 'o1' }); // the whole-order refund event that used to reverse the sale
    expect(f.entries().find(e => e.source_id === 'o1')?.status).toBe('posted');
    expect(f.net('4010')).toBe(6000);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(0);
  });
});
