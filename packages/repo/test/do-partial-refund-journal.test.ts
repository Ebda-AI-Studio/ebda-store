// LIVE DEFECT (money, P1, QA store): a COD order of 16000 = item 10000 + shipping 6000. A refund by line of the only line
// (cash, restock) is recorded as 10000, but the whole-order refund event reversed the WHOLE sale entry (Dr 4000 10000 + Dr 4010
// 6000, Cr Cash COD 16000): the books moved 16000 while the refund record moved 10000, and the later 6000 refund had nothing
// left to reverse. The refund journal now reverses EXACTLY the refunded money. node:sqlite on the real StoreDO schema.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema } from '../src/do/payments';
import {
  countRefundJournalExcess,
  countRefundJournalMissing,
  countRefundLoyaltyMissing,
  refundJournalHeadroom,
  trialBalance,
} from '../src/do/ledger';
import { takeMoneyAlerts } from '../src/do/refundable';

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

function fixture(provider: 'cod' | 'paymob') {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('s1', 1)`);
  x(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', 's1', 'Tee', 'tee', 10000, 5, 'active', 4000)`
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
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 1, 10000, 10000, 4000)`
  );
  x(
    `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', ?, 'completed', 16000, ?, ?)`,
    provider,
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
  /** the refund by line of the only line (what the return flow records), then the whole-order refund event's journal */
  const refundOnlyLine = (method: 'cash' | 'manual') => {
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
    return returnId;
  };
  /** net of every line on an account code (credit - debit for revenue) */
  const net = (code: string) => {
    const r = q(
      `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
      code
    )[0];
    return r.n as number;
  };
  const revenueNet = () => ['4000', '4010', '4090'].reduce((s, c) => s + net(c), 0);
  const refundDebits = () =>
    q(
      `SELECT COALESCE(SUM(l.debit), 0) AS d FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.source_id LIKE 'o1:partial:%' AND e.source_id NOT LIKE '%:cogs'`
    )[0].d as number;
  return { raw, db, x, q, op, refundOnlyLine, net, revenueNet, refundDebits };
}

describe('refund journal reverses exactly the refunded amount', () => {
  it('(a) the live scenario: refund by line of the only line books Dr sales 10000, Cr Cash COD 10000; shipping untouched', () => {
    const f = fixture('cod');
    f.refundOnlyLine('cash');
    // the refund record
    expect(f.q('SELECT refund_amount FROM returns')[0].refund_amount).toBe(10000);
    // the whole-order refund event's journal
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.net('4000')).toBe(0); // 10000 sale - 10000 refunded
    expect(f.net('4010')).toBe(6000); // shipping income stays booked
    expect(f.net('1020')).toBe(-6000); // Cash COD: debit 16000 - credit 10000 = 6000 still held
    const entries = f.q(
      `SELECT e.source_id, e.status FROM journal_entries e WHERE e.source = 'order' ORDER BY e.created_at, e.rowid`
    );
    expect(entries.find(e => e.source_id === 'o1')?.status).toBe('posted'); // the sale is NOT reversed
    const settle = f.q(
      `SELECT l.debit, l.credit, a.code FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.source_id LIKE 'o1:partial:%' AND e.source_id NOT LIKE '%:cogs' AND e.source_id NOT LIKE '%settle%' ORDER BY a.code`
    );
    expect(settle).toEqual([
      { debit: 0, credit: 10000, code: '1020' },
      { debit: 10000, credit: 0, code: '4000' },
    ]);
  });

  it('(a) also: COGS comes back once every line is returned', () => {
    const f = fixture('cod');
    f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.net('5000')).toBe(0);
    expect(f.net('1200')).toBe(0);
  });

  it('(b) then the remaining 6000 refunds: total reversal 16000, never more', () => {
    const f = fixture('cod');
    f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' });
    // the shipping 6000 is refunded outside a return (booked on the order), journaled amount-only
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:ship', amount: 6000 });
    expect(f.refundDebits()).toBe(16000);
    expect(refundJournalHeadroom(f.db, { storeId: 's1', orderId: 'o1' }).headroom).toBe(0);
    // a further refund can never reverse more than was booked: clamped to 0, recorded as an alert, the call does not fail
    takeMoneyAlerts();
    const extra = f.op('journalAmountOnlyRefund', {
      orderId: 'o1',
      refundKey: 'refund:extra',
      amount: 500,
    });
    expect(extra).toMatchObject({ posted: 0, skipped: 'clamped' });
    expect(extra.moneyAlerts[0]).toMatchObject({ kind: 'refund_journal_clamped', orderId: 'o1' });
    expect(f.refundDebits()).toBe(16000);
    expect(
      f.q(`SELECT details FROM payment_events WHERE event_type = 'refund_reconcile_review'`)
    ).toHaveLength(1);
    // a replay of the whole-order event after the final refund posts nothing more
    expect(f.op('journalRefund', { orderId: 'o1' })).toEqual({ reversed: 0 });
    expect(f.refundDebits()).toBe(16000);
  });

  it('(b) an over-large amount-only refund is clamped to what is left, never refused', () => {
    const f = fixture('cod');
    f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' });
    const r = f.op('journalAmountOnlyRefund', {
      orderId: 'o1',
      refundKey: 'refund:big',
      amount: 9000,
    });
    expect(r.posted).toBe(1);
    expect(f.refundDebits()).toBe(16000); // 10000 + the 6000 left, not 19000
    expect(r.moneyAlerts[0].context).toMatchObject({ wanted: 9000, posted: 6000, short: 3000 });
  });

  it('(c) a full refund in one step is unchanged: the whole sale and COGS are reversed', () => {
    const f = fixture('cod');
    f.x(`UPDATE payments SET refunded_amount = 16000`);
    f.x(`UPDATE orders SET status = 'refunded', payment_status = 'refunded'`);
    expect(f.op('journalRefund', { orderId: 'o1' })).toEqual({ reversed: 2 });
    expect(f.net('4000')).toBe(0);
    expect(f.net('4010')).toBe(0);
    expect(f.net('1020')).toBe(0);
  });

  it('(c) a cancel with no refund money recorded still reverses the whole sale (unchanged)', () => {
    const f = fixture('cod');
    expect(f.op('journalRefund', { orderId: 'o1' })).toEqual({ reversed: 2 });
    expect(f.net('4010')).toBe(0);
  });

  it('(d) an online (gateway) order refunded by line books only the refunded amount to the online cash account', () => {
    const f = fixture('paymob');
    f.refundOnlyLine('manual');
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.net('4000')).toBe(0);
    expect(f.net('4010')).toBe(6000);
    expect(f.net('1000')).toBe(-6000); // Cash Online keeps the shipping
    expect(f.refundDebits()).toBe(10000);
  });

  it('(d) a refund record bigger than the item side also reverses shipping, only the excess', () => {
    const f = fixture('paymob');
    f.refundOnlyLine('manual');
    f.x(`UPDATE returns SET refund_amount = 12000`);
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.net('4000')).toBe(0);
    expect(f.net('4010')).toBe(4000); // 6000 - 2000 of shipping refunded
  });

  it('out of order and twice: a return plus a 3000 provider refund book 13000, whichever event runs first', () => {
    for (const order of ['return-first', 'amount-first'] as const) {
      const f = fixture('cod');
      f.refundOnlyLine('cash');
      f.x(`UPDATE payments SET refunded_amount = 3000`);
      const whole = () => f.op('journalRefund', { orderId: 'o1' });
      const amount = () =>
        f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:p1', amount: 3000 });
      if (order === 'return-first') {
        whole();
        amount();
      } else {
        amount();
        whole();
      }
      whole();
      amount();
      expect(f.refundDebits()).toBe(13000);
      expect(f.net('4010')).toBe(6000);
      expect(f.net('4000') + f.net('4090')).toBe(-3000);
      expect(trialBalance(f.db, 's1').balanced).toBe(true);
    }
  });

  it('(e) a retry posts nothing new, with or without an idempotency key', () => {
    const f = fixture('cod');
    f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' }, 'journal-refund:o1');
    const count = () => f.q(`SELECT count(*) n FROM journal_entries`)[0].n as number;
    const before = count();
    f.op('journalRefund', { orderId: 'o1' }, 'journal-refund:o1');
    expect(count()).toBe(before);
    expect(f.op('journalRefund', { orderId: 'o1' })).toEqual({ reversed: 0 });
    expect(count()).toBe(before);
  });

  it('(f) trial balance holds and the P&L revenue delta equals the sum of the refund records', () => {
    const f = fixture('cod');
    const revenueBefore = f.revenueNet();
    expect(revenueBefore).toBe(16000);
    f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' });
    const refundRecords = f.q(
      `SELECT COALESCE(SUM(refund_amount), 0) AS s FROM returns WHERE status = 'completed'`
    )[0].s as number;
    expect(refundRecords).toBe(10000);
    expect(revenueBefore - f.revenueNet()).toBe(refundRecords);
    let tb = trialBalance(f.db, 's1');
    expect(tb.balanced).toBe(true);
    expect(tb.debit).toBe(tb.credit);
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:ship', amount: 6000 });
    expect(revenueBefore - f.revenueNet()).toBe(16000);
    tb = trialBalance(f.db, 's1');
    expect(tb.balanced).toBe(true);
  });
});

describe('daily reconcile: refund journals that exceed the refund records', () => {
  it('flags the live defect shape (whole sale reversed, 10000 refunded) and not a correct or a cancelled order', () => {
    const bad = fixture('cod');
    bad.refundOnlyLine('cash');
    bad.op('journalRefund', { orderId: 'o1' });
    expect(countRefundJournalExcess(bad.db, 's1').orders).toBe(0);
    // simulate the pre-fix whole reversal of the sale entry
    bad.x(`UPDATE journal_entries SET status = 'reversed' WHERE source_id = 'o1'`);
    expect(countRefundJournalExcess(bad.db, 's1')).toMatchObject({ orders: 1, sample: ['o1'] });
    const cancelled = fixture('cod');
    cancelled.op('journalRefund', { orderId: 'o1' });
    cancelled.x(`UPDATE orders SET status = 'cancelled'`);
    expect(countRefundJournalExcess(cancelled.db, 's1').orders).toBe(0);
  });
});

describe('daily reconcile: completed refund returns with no refund journal (MISSING, not only excess)', () => {
  it('counts a cash return whose `:partial:` entry is absent, ignores a booked one, a recent one and a cancelled order', () => {
    const f = fixture('cod');
    const returnId = f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' });
    expect(countRefundJournalMissing(f.db, 's1', 0)).toEqual({ returns: 0, sample: [] });
    // the live defect: the refund entry was rolled back, nothing booked
    f.x(
      `DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_id LIKE 'o1:partial:%')`
    );
    f.x(`DELETE FROM journal_entries WHERE source_id LIKE 'o1:partial:%'`);
    expect(countRefundJournalMissing(f.db, 's1', 0)).toEqual({
      returns: 1,
      sample: [`o1:partial:${returnId}`],
    });
    // the daily reconcile op carries it (the sweep alerts on it): grace is the default hour, so age the return first
    f.x(`UPDATE returns SET updated_at = updated_at - 7200000`);
    expect(
      f.op('journalStaleCount', { day: '2026-11-30', maxAgeHours: 24 }).refundMissing.returns
    ).toBe(1);
    f.x(`UPDATE returns SET updated_at = updated_at + 7200000`);
    // a return finished a moment ago may still have its event queued: inside the grace window it is not counted
    expect(countRefundJournalMissing(f.db, 's1', 3_600_000).returns).toBe(0);
    // a cancelled / refunded order is reversed whole, not by a `:partial:` entry
    f.x(`UPDATE orders SET status = 'cancelled'`);
    expect(countRefundJournalMissing(f.db, 's1', 0).returns).toBe(0);
  });
});

describe('missing refund journals: the same set the repair books (any method once every unit is back)', () => {
  const unbook = (f: ReturnType<typeof fixture>) => {
    f.x(
      `DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_id LIKE 'o1:partial:%')`
    );
    f.x(`DELETE FROM journal_entries WHERE source_id LIKE 'o1:partial:%'`);
  };
  it('a store-credit return of an order with every unit back is counted; the same return on a partly-returned order is not', () => {
    const f = fixture('cod');
    const returnId = f.refundOnlyLine('cash');
    f.op('journalRefund', { orderId: 'o1' });
    unbook(f);
    f.x(`UPDATE returns SET refund_method = 'store_credit' WHERE id = ?`, returnId);
    expect(countRefundJournalMissing(f.db, 's1', 0)).toEqual({
      returns: 1,
      sample: [`o1:partial:${returnId}`],
    });
    // a unit of the order is still out: the repair has no item-level entry for a store-credit return, so it is not counted
    f.x(`UPDATE order_items SET quantity = 2 WHERE id = 'i1'`);
    expect(countRefundJournalMissing(f.db, 's1', 0).returns).toBe(0);
    // a manual method is counted either way
    f.x(`UPDATE returns SET refund_method = 'cash' WHERE id = ?`, returnId);
    expect(countRefundJournalMissing(f.db, 's1', 0).returns).toBe(1);
  });
});

describe('daily reconcile: refunds whose loyalty clawback never ran', () => {
  it('counts an order that earned points and kept them after a cash refund; clear once revoked', () => {
    const f = fixture('cod');
    f.x(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled, loyalty_enabled, loyalty_settings) VALUES ('s1', 1, 1, ?)`,
      JSON.stringify({
        pointsPerEgp: 1,
        expirationMonths: 12,
        minRedeemPoints: 1,
        maxRedeemPercent: 100,
      })
    );
    f.x(
      `INSERT OR IGNORE INTO customers (id, store_id, first_name, last_name) VALUES ('cust', 's1', 'A', 'B')`
    );
    f.op('loyaltyEarn', { customerId: 'cust', orderId: 'o1', featureEnabled: true });
    expect(
      f.q(`SELECT points FROM loyalty_transactions WHERE type = 'earn_purchase'`)[0].points
    ).toBeGreaterThan(0);
    f.refundOnlyLine('cash');
    // the live defect: the clawback threw, so no revoke row exists
    f.x(`DELETE FROM loyalty_transactions WHERE type = 'adjust'`);
    expect(countRefundLoyaltyMissing(f.db, 's1', 0)).toEqual({ orders: 1, sample: ['o1'] });
    expect(countRefundLoyaltyMissing(f.db, 's1', 3_600_000).orders).toBe(0); // inside the grace window
    f.op('loyaltyReverseEarned', { orderId: 'o1' });
    expect(countRefundLoyaltyMissing(f.db, 's1', 0).orders).toBe(0);
  });
});
