// BOOKS (register row 3155): a refund of a WALLET-PAID order paid out in cash must never credit the wallet account 2150 (the books
// would say the customer holds credit they were just paid, and the cash account would never go down), whichever refund path books
// it; and the VAT a partial refund takes back is pro rata to the refund (the line's share), never the whole VAT. node:sqlite on the
// real StoreDO schema, like do-partial-refund-journal.test.ts.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema } from '../src/do/payments';

const DAY = 86_400_000;
const COA: Array<[string, string, string]> = [
  ['1000', 'Cash Online', 'asset'],
  ['1010', 'Cash Card', 'asset'],
  ['1020', 'Cash COD', 'asset'],
  ['1030', 'Bank Main', 'asset'],
  ['1200', 'Inventory', 'asset'],
  ['2100', 'Tax Payable', 'liability'],
  ['2150', 'Wallet', 'liability'],
  ['2160', 'Store credit', 'liability'],
  ['4000', 'Sales', 'revenue'],
  ['4010', 'Shipping Income', 'revenue'],
  ['4090', 'Sales returns', 'revenue'],
  ['5000', 'COGS', 'expense'],
];
const TOTAL = 18240;

/** 2 lines of 5000 + shipping 6000 + VAT 14% on all 16000 = 2240: total 18240. `wallet` of it was paid from the customer wallet. */
function fixture(wallet: number, provider = 'cod') {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('s1', 1)`);
  x(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', 's1', 'Tee', 'tee', 5000, 5, 'active', 2000)`
  );
  x(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', 's1', 'A', 'B', 'cust')`
  );
  x(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, tax_included_in_price, taxable_amount, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES ('o1', 's1', 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, 2240, 0, 16000, 6000, ${TOTAL}, ?, '{}', '{}', ?, ?, ?)`,
    wallet,
    Date.now() - DAY,
    Date.now() - DAY,
    Date.now() - 3 * DAY
  );
  for (const i of [1, 2])
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i${i}', 'o1', 'p1', 'Tee', 1, 5000, 5000, 2000)`
    );
  if (wallet > 0) {
    x(
      `INSERT INTO customer_wallets (id, store_id, customer_id, balance, created_at, updated_at) VALUES ('w1', 's1', 'cust', 0, ?, ?)`,
      Date.now(),
      Date.now()
    );
    x(
      `INSERT INTO wallet_transactions (id, store_id, wallet_id, customer_id, amount, balance_after, type, idempotency_key, order_id, created_at)
       VALUES ('wt-spend', 's1', 'w1', 'cust', ?, 0, 'order_payment', 'order-payment:o1', 'o1', ?)`,
      -wallet,
      Date.now()
    );
  }
  if (wallet < TOTAL)
    x(
      `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', ?, 'completed', ?, ?, ?)`,
      provider,
      TOTAL - wallet,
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
  /** debit - credit per account code over every posted line */
  const net = (): Record<string, number> =>
    Object.fromEntries(
      q(
        `SELECT a.code AS code, SUM(l.debit) - SUM(l.credit) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id GROUP BY a.code`
      ).map(r => [r.code, Number(r.n)])
    );
  /** the lines of the REFUND entries only (the `:partial:` ones, not their COGS twins), as "code debit/credit" */
  const refundLines = () =>
    q(
      `SELECT a.code AS code, l.debit AS d, l.credit AS c FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
        WHERE e.source_id LIKE 'o1:partial:%' AND e.source_id NOT LIKE '%:cogs' ORDER BY e.created_at, e.rowid, l.rowid`
    ).map(r => `${r.code} ${r.d}/${r.c}`);
  const returnLine = (line: string, method: string) => {
    const returnId = op('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: [{ orderItemId: line, productId: 'p1', quantity: 1, productName: 'Tee' }],
    }).returnId as string;
    op('returnStatus', { returnId, status: 'approved', userId: 'u1' });
    op('returnStatus', { returnId, status: 'received', userId: 'u1' });
    op('returnClaim', { returnId, refundMethod: method });
    op('returnFinish', { returnId, refundMethod: method, userId: 'u1' });
    return returnId;
  };
  /** the refund entries' credit lines by account code (what each refund paid out of / into) */
  const credits = (): string[] =>
    q(
      `SELECT a.code AS code FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
        WHERE e.source_id LIKE 'o1:partial:%' AND e.source_id NOT LIKE '%:cogs' AND l.credit > 0 ORDER BY e.created_at, e.rowid, l.rowid`
    ).map(r => r.code as string);
  /** record the method the merchant really used (the return flow finished as cash; the journal reads the row) */
  const setMethod = (method: string) => x(`UPDATE returns SET refund_method = ?`, method);
  /** an amount-only return: it has no item lines (the repair / replay books it through the amount-only op) */
  const deleteReturnLines = (returnId: string) =>
    x(`DELETE FROM return_items WHERE return_id = ?`, returnId);
  return { op, net, refundLines, returnLine, credits, setMethod, deleteReturnLines };
}

describe('a wallet-paid order refunded in cash never credits the wallet account', () => {
  it('a partial cash return books Cr cash, and the wallet liability the sale consumed stays consumed', () => {
    const f = fixture(TOTAL);
    const r = f.returnLine('i1', 'cash');
    f.op('journalPartialReturn', {
      orderId: 'o1',
      refundKey: r,
      items: [{ orderItemId: 'i1', quantity: 1 }],
    });
    expect(f.refundLines()).toEqual(['4000 5000/0', '2100 700/0', '1020 0/5700']);
    expect(f.net()['2150']).toBe(TOTAL); // the sale's Dr 2150 is all that is on it
  });

  it('the whole-order path books the SAME account when the last unit comes back (it used to credit 2150)', () => {
    const f = fixture(TOTAL);
    f.returnLine('i1', 'cash');
    f.returnLine('i2', 'cash');
    f.op('journalRefund', { orderId: 'o1' });
    // each refund entry: goods + its VAT debited, cash credited, never the wallet account
    expect(f.refundLines()).toEqual([
      '4000 5000/0',
      '2100 700/0',
      '1020 0/5700',
      '4000 5000/0',
      '2100 700/0',
      '1020 0/5700',
    ]);
    const net = f.net();
    expect(net['2150']).toBe(TOTAL); // no phantom wallet credit: the customer holds nothing they were just paid
    expect(net['1020']).toBe(-11400); // the cash that went out is out of the cash account
  });

  it('an amount-only refund (shipping, outside a return) of a wallet-paid order credits cash, not the wallet', () => {
    const f = fixture(TOTAL);
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:ship', amount: 3000 });
    const lines = f.refundLines();
    expect(lines.some(l => l.startsWith('2150'))).toBe(false);
    expect(lines).toContain('1020 0/3000');
    expect(f.net()['2150']).toBe(TOTAL);
  });

  it('a cash-paid order is unchanged: the same entries, the same cash account', () => {
    const f = fixture(0);
    f.returnLine('i1', 'cash');
    f.returnLine('i2', 'cash');
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.refundLines().filter(l => l.startsWith('1020'))).toEqual([
      '1020 0/5700',
      '1020 0/5700',
    ]);
    expect(f.net()['2150'] ?? 0).toBe(0);
  });
});

// BOOKS (found by the #1456 review): the refund leg is the account of the REFUND METHOD, not the sale's. A cash refund of a card
// order used to credit the card clearing account (the sale's), so cash never went down.
describe('every payment method x refund method: which account the refund leg credits', () => {
  // the sale's own tender account (PROVIDER_TO_CASH_CODE); a wallet-only sale has none and falls back to the cash-on-delivery account
  const sale: Array<[string, number, string]> = [
    ['paymob', 0, '1000'],
    ['kashier', 0, '1010'],
    ['instapay', 0, '1000'],
    ['cod', 0, '1020'],
    ['(wallet only)', TOTAL, '1020'],
  ];
  // method -> account: cash and bank are their own accounts; the provider methods and "manual" (record only) follow the sale's
  // tender; store credit is a liability, not a payout
  const expected = (m: string, saleAcct: string): string =>
    m === 'cash'
      ? '1020'
      : m === 'bank_transfer'
        ? '1030'
        : m === 'store_credit'
          ? '2160'
          : saleAcct; // manual, original
  const methods = ['cash', 'bank_transfer', 'manual', 'original', 'store_credit'];
  for (const [provider, wallet, saleAcct] of sale)
    for (const method of methods) {
      it(`${provider} sale, ${method} refund: partial return credits ${expected(method, saleAcct)}`, () => {
        const f = fixture(wallet, provider === '(wallet only)' ? 'cod' : provider);
        const r = f.returnLine('i1', 'cash');
        f.setMethod(method);
        f.op('journalPartialReturn', {
          orderId: 'o1',
          refundKey: r,
          items: [{ orderItemId: 'i1', quantity: 1 }],
        });
        expect(f.credits()).toEqual([expected(method, saleAcct)]);
      });
      // a provider refund moves the payment's refunded amount, which this node fixture does not run (the whole-sale reversal
      // handles it, covered by the existing journal tests): the whole-order table covers the methods the merchant books by hand
      if (method === 'original') continue;
      it(`${provider} sale, ${method} refund: the whole-order path credits ${expected(method, saleAcct)} too`, () => {
        const f = fixture(wallet, provider === '(wallet only)' ? 'cod' : provider);
        f.returnLine('i1', 'cash');
        f.returnLine('i2', 'cash');
        f.setMethod(method);
        f.op('journalRefund', { orderId: 'o1' });
        expect(f.credits()).toEqual([expected(method, saleAcct), expected(method, saleAcct)]);
      });
    }

  for (const [provider, wallet, saleAcct] of sale)
    for (const method of ['cash', 'bank_transfer', 'manual']) {
      it(`${provider} sale, item-less ${method} return (amount-only path, as the repair / replay books it): credits ${expected(method, saleAcct)}`, () => {
        const f = fixture(wallet, provider === '(wallet only)' ? 'cod' : provider);
        const r = f.returnLine('i1', 'cash');
        f.setMethod(method);
        f.deleteReturnLines(r);
        f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: r, amount: 5700 });
        expect(f.credits()).toEqual([expected(method, saleAcct)]);
      });
    }
  it('a provider refund (a key that matches no return) keeps the sale’s tender: the card clearing account', () => {
    const f = fixture(0, 'kashier');
    f.op('journalAmountOnlyRefund', {
      orderId: 'o1',
      refundKey: 'refund:provider-1',
      amount: 3000,
    });
    expect(f.credits()).toEqual(['1010']);
  });

  it('the live case: a CASH refund of a CARD-paid order takes the money out of cash and leaves the card clearing account', () => {
    const f = fixture(0, 'kashier');
    const r = f.returnLine('i1', 'cash');
    f.op('journalPartialReturn', {
      orderId: 'o1',
      refundKey: r,
      items: [{ orderItemId: 'i1', quantity: 1 }],
    });
    expect(f.net()['1010']).toBe(TOTAL); // the card clearing account still holds the whole sale: nothing came out of it
    expect(f.net()['1020']).toBe(-5700); // the cash that was handed over
  });
});

describe('VAT on a partial refund is pro rata, never the whole VAT', () => {
  it('one line back takes back that line’s VAT (700 of 2240), the delivery VAT stays on 2100', () => {
    const f = fixture(0);
    const r = f.returnLine('i1', 'cash');
    f.op('journalPartialReturn', {
      orderId: 'o1',
      refundKey: r,
      items: [{ orderItemId: 'i1', quantity: 1 }],
    });
    expect(f.refundLines()).toEqual(['4000 5000/0', '2100 700/0', '1020 0/5700']);
    expect(f.net()['2100']).toBe(-(2240 - 700));
  });

  it('every line back takes the goods’ VAT only; the VAT of the delivery the store kept stays on 2100', () => {
    const f = fixture(0);
    f.returnLine('i1', 'cash');
    f.returnLine('i2', 'cash');
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.net()['2100']).toBe(-840); // 2240 - 2 x 700: the delivery's VAT
    expect(f.net()['4010']).toBe(-6000); // the delivery income is kept too
  });
});
