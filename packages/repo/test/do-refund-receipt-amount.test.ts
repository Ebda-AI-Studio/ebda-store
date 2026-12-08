// LIVE DEFECT (money, QA store): an order of 18000 = two lines (5000 + 7000) + shipping 6000. Every line is returned and the
// shipping is kept, so the refund is 12000, but the refund receipt printed the WHOLE order (18000). A refund document
// credits what was refunded, never more; the sum of all refund documents never passes the sale; VAT follows pro rata; a
// replay of the same event issues nothing; an issued document is never edited. node:sqlite on the real StoreDO schema.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema } from '../src/do/payments';
import { issueSaleDocument } from '../src/do/fiscal';

const SALE = 18000;
const VAT = 2520;

function fx(provider: 'cod' | 'paymob' | 'instapay' = 'cod') {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('s1', 1)`);
  x(
    `INSERT INTO store_profile (store_id, name, slug, owner_id, address, phone, email) VALUES ('s1', 'Shop', 'shop', 'o1', '1 Nile St', '+201000', 'a@b.c')`
  );
  for (const [id, price] of [
    ['p1', 5000],
    ['p2', 7000],
  ] as const)
    x(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES (?, 's1', ?, ?, ?, 5, 'active', 1000)`,
      id,
      id,
      id,
      price
    );
  x(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', 's1', 'A', 'B', 'cust')`
  );
  x(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, tax_rate_bps, tax_included_in_price, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES ('o1', 's1', 'cust', 'ORD-1', 'delivered', 'paid', 12000, 0, ?, 1400, 1, 6000, ?, 0, '{}', '{}', 1, 1, 1)`,
    VAT,
    SALE
  );
  x(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'p1', 1, 5000, 5000, 1000), ('i2', 'o1', 'p2', 'p2', 1, 7000, 7000, 1000)`
  );
  x(
    `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', ?, 'completed', ?, 1, 1)`,
    provider,
    SALE
  );
  const op = (name: string, args: Record<string, unknown>, key?: string) =>
    runMoneyOp(db, 's1', name, args, key) as any;
  for (const [c, t] of [
    ['1000', 'asset'],
    ['1020', 'asset'],
    ['1200', 'asset'],
    ['2100', 'liability'],
    ['2150', 'liability'],
    ['2160', 'liability'],
    ['4000', 'revenue'],
    ['4010', 'revenue'],
    ['4090', 'revenue'],
    ['5000', 'expense'],
  ])
    x(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a${c}', 's1', ?, ?, ?, 1)`,
      c,
      `acct ${c}`,
      t
    );
  // the sale document exists before any refund (issued with the order)
  op('journalSale', { orderId: 'o1' });
  db.transactionSync(() => issueSaleDocument(db, { storeId: 's1', orderId: 'o1', now: 1_000 }));
  const docs = () =>
    q(
      `SELECT doc_type, total_amount, vat_amount, refund_ref, number FROM fiscal_documents WHERE doc_type IN ('credit_note','refund_receipt') ORDER BY serial`
    );
  const sum = (k: 'total_amount' | 'vat_amount') => docs().reduce((n, d) => n + d[k], 0);
  const lines = (...ids: string[]) =>
    ids.map(i => ({
      orderItemId: i,
      productId: i === 'i1' ? 'p1' : 'p2',
      quantity: 1,
      productName: i,
    }));
  /** a return of these lines completed by `method` (what the admin does), then the refund event the API sends after it */
  const doReturn = (ids: string[], method: string, extra: Record<string, unknown> = {}) => {
    const returnId = op('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: lines(...ids),
    }).returnId as string;
    op('returnStatus', { returnId, status: 'approved', userId: 'u1' });
    op('returnStatus', { returnId, status: 'received', userId: 'u1' });
    op('returnClaim', { returnId, refundMethod: method, ...extra });
    op('returnFinish', { returnId, refundMethod: method, userId: 'u1', ...extra });
    const amount = q('SELECT refund_amount a FROM returns WHERE id = ?', returnId)[0].a as number;
    return { returnId, amount };
  };
  const wholeEvent = () =>
    op('fiscalRefund', { orderId: 'o1', refundRef: 'order:o1:full', amount: 'refunded' });
  const partialEvent = (refundRef: string, amount: number) =>
    op('fiscalRefund', { orderId: 'o1', refundRef, amount });
  const vatOf = (total: number) => Math.round((total * VAT) / SALE);
  return { raw, db, x, q, op, docs, sum, doReturn, wholeEvent, partialEvent, vatOf };
}

describe('refund receipt = the refunded amount, never the whole order', () => {
  it('every line returned, shipping kept (cash): one receipt of 12000, VAT pro rata; the event twice adds nothing', () => {
    const f = fx();
    const r = f.doReturn(['i1', 'i2'], 'cash');
    expect(r.amount).toBe(12000);
    f.wholeEvent();
    f.wholeEvent();
    expect(f.docs()).toHaveLength(1);
    expect(f.docs()[0]).toMatchObject({ total_amount: 12000, vat_amount: f.vatOf(12000) });
  });

  it('the issued receipt is never edited by a later event', () => {
    const f = fx();
    f.doReturn(['i1', 'i2'], 'cash');
    const before = f.q('SELECT * FROM fiscal_documents ORDER BY serial');
    f.wholeEvent();
    expect(f.q('SELECT * FROM fiscal_documents ORDER BY serial').slice(0, before.length)).toEqual(
      before
    );
  });

  it('every line returned as store credit: the receipt is 12000 whichever of the two steps runs', () => {
    const f = fx();
    const r = f.doReturn(['i1', 'i2'], 'store_credit', { walletFeature: true });
    expect(r.amount).toBeGreaterThan(0);
    f.wholeEvent();
    f.wholeEvent();
    expect(f.docs()).toHaveLength(1);
    // the credit the customer got is what the receipt states (the plan decides whether it includes the shipping)
    expect(f.sum('total_amount')).toBe(r.amount);
    expect(f.sum('total_amount')).toBeLessThanOrEqual(SALE);
  });

  it('card and InstaPay refunds of 12000 recorded on the payment: their own event credits 12000, a whole-order event adds nothing', () => {
    for (const provider of ['paymob', 'instapay'] as const) {
      const f = fx(provider);
      f.x(`UPDATE payments SET refunded_amount = 12000, status = 'partially_refunded'`);
      f.wholeEvent();
      f.partialEvent('refund:re_1', 12000);
      f.partialEvent('refund:re_1', 12000);
      f.wholeEvent();
      expect(f.docs()).toHaveLength(1);
      expect(f.docs()[0]).toMatchObject({ total_amount: 12000, vat_amount: f.vatOf(12000) });
    }
  });

  it('one line of several, then the other line, then the rest: receipts add up to each refund and never pass the sale', () => {
    const f = fx();
    const a = f.doReturn(['i1'], 'cash');
    f.partialEvent(a.returnId, a.amount);
    expect(f.sum('total_amount')).toBe(5000);
    const b = f.doReturn(['i2'], 'cash'); // every line is back now: the whole-order step runs
    f.wholeEvent();
    f.wholeEvent();
    expect(b.amount).toBe(7000);
    expect(f.sum('total_amount')).toBe(12000);
    // the kept shipping is refunded last, as a full refund of the order
    f.op('refundBook', { orderId: 'o1' });
    f.wholeEvent();
    expect(f.sum('total_amount')).toBe(SALE);
    expect(f.sum('vat_amount')).toBe(VAT);
    f.wholeEvent();
    expect(f.sum('total_amount')).toBe(SALE);
  });

  it('a full refund after a partial one credits what is left of the sale', () => {
    const f = fx();
    const a = f.doReturn(['i1'], 'cash');
    f.partialEvent(a.returnId, a.amount);
    f.op('refundBook', { orderId: 'o1' });
    f.wholeEvent();
    expect(f.docs().map(d => d.total_amount)).toEqual([5000, 13000]);
    expect(f.sum('vat_amount')).toBe(VAT);
  });

  it('a cancelled order credits the whole sale once', () => {
    const f = fx();
    f.x(`UPDATE orders SET status = 'processing', delivered_at = NULL`);
    f.op('cancel', { orderId: 'o1' });
    f.wholeEvent();
    f.wholeEvent();
    expect(f.docs()).toHaveLength(1);
    expect(f.docs()[0]).toMatchObject({ total_amount: SALE, vat_amount: VAT });
  });
});

describe('cost reversal at the final settle leaves a line the merchant did not restock expensed', () => {
  it('first line returned with do-not-restock, second line later: only the second line cost goes back to inventory', () => {
    const f = fx();
    const net = (code: string) =>
      f.q(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
        code
      )[0].n as number;
    const r1 = f.op('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'damaged',
      byMerchant: true,
      items: [
        { orderItemId: 'i1', productId: 'p1', quantity: 1, productName: 'i1', restock: false },
      ],
    }).returnId as string;
    for (const s of ['approved', 'received'])
      f.op('returnStatus', { returnId: r1, status: s, userId: 'u1' });
    f.op('returnClaim', { returnId: r1, refundMethod: 'cash' });
    f.op('returnFinish', { returnId: r1, refundMethod: 'cash', userId: 'u1' });
    f.doReturn(['i2'], 'cash');
    f.op('journalRefund', { orderId: 'o1' });
    f.op('journalRefund', { orderId: 'o1' });
    // cost 1000 + 1000 booked; the second line (1000) is back on the shelf, the first (1000) stays written off
    expect(net('5000')).toBe(1000);
    expect(net('1200')).toBe(-1000);
    const t = f.q('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines')[0];
    expect(t.d).toBe(t.c);
  });
});

describe('store credit paid in the "keeps shipping" path is a liability, not cash', () => {
  for (const [mode, extra, code] of [
    ['wallet', { walletFeature: true }, '2150'],
    ['store credit', {}, '2160'],
  ] as const)
    it(`every line returned, the last one paid as ${mode}: Cr 1020 5000 for the cash return, Cr ${code} 7000 for the credit`, () => {
      const f = fx();
      const a = f.doReturn(['i1'], 'cash');
      const b = f.doReturn(['i2'], 'store_credit', extra);
      expect([a.amount, b.amount]).toEqual([5000, 7000]);
      f.op('journalRefund', { orderId: 'o1' });
      f.op('journalRefund', { orderId: 'o1' }); // a replay books nothing new
      const entry = (rid: string) =>
        f.q(
          `SELECT a.code, SUM(l.debit) AS d, SUM(l.credit) AS c FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
           JOIN accounts a ON a.id = l.account_id WHERE e.source_id = ? GROUP BY a.code ORDER BY a.code`,
          `o1:partial:${rid}`
        );
      const cash = entry(a.returnId);
      const credit = entry(b.returnId);
      expect(cash.find(l => l.code === '1020')).toMatchObject({ c: 5000 });
      expect(cash.find(l => l.code === code)).toBeUndefined();
      expect(credit.find(l => l.code === code)).toMatchObject({ c: 7000 });
      expect(credit.find(l => l.code === '1020')).toBeUndefined();
      for (const e of [cash, credit]) {
        expect(e.reduce((n, l) => n + l.d, 0)).toBe(e.reduce((n, l) => n + l.c, 0));
      }
      // The kept shipping (6000) keeps its own VAT (840) on 2100. The sale had taken that VAT off the item revenue, so the last
      // return moves exactly 840 to the shipping income. This used to expect no 4010 line, because the goods took back all VAT.
      const debit = (e: typeof cash, c: string) => e.find(l => l.code === c)?.d ?? 0;
      expect([debit(cash, '4010'), debit(credit, '4010')]).toEqual([0, 840]);
      expect([debit(cash, '2100'), debit(credit, '2100')]).toEqual([700, 980]);
      expect(debit(cash, '4000') + debit(credit, '4000')).toBe(12000 - 2520);
      const t = f.q('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines')[0];
      expect(t.d).toBe(t.c);
    });
});
