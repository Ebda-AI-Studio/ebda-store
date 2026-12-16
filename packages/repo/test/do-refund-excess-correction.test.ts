// LIVE CASE (money, Amelia, order ORD-TPBNXA-IKWM3): the sale JE-2026-000028 (Cr 4000 100, Cr 4010 60, Dr 1020 160) was
// REVERSED WHOLE by JE-2026-000031 "refund applied" while only 100 was refunded. This pins the repair (`correctRefundExcess`, money op
// `journalCorrectExcess`), design docs/plans/2026-12-16-refund-correction-books.md v2: the correction RE-POSTS the sale and every
// recorded refund is then booked through its ORDINARY path, so the books equal those of a CONTROL order refunded the ordinary way
// (every account net, COGS accounts 5000 / 1200 excluded). One table drives the cases. Same amounts x100 on the real StoreDO schema
// (node:sqlite), as do-partial-refund-journal.test.ts.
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
  ['1030', 'Bank', 'asset'],
  ['1200', 'Inventory', 'asset'],
  ['2100', 'Tax Payable', 'liability'],
  ['2150', 'Wallet', 'liability'],
  ['2160', 'Store credit', 'liability'],
  ['4000', 'Sales', 'revenue'],
  ['4010', 'Shipping Income', 'revenue'],
  ['4020', 'COD fee income', 'revenue'],
  ['4090', 'Sales returns', 'revenue'],
  ['5000', 'COGS', 'expense'],
];

interface Opts {
  /** VAT on the order (piastres, added on top: total = 10000 + shipping + tax) */
  tax?: number;
  shipping?: number;
  /** how the customer paid: cash on delivery (1020) or a card (1000) */
  provider?: 'cod' | 'paymob';
}

function fixture(o: Opts = {}) {
  const tax = o.tax ?? 0;
  const shipping = o.shipping ?? 6000;
  const total = 10000 + shipping + tax;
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
     VALUES ('o1', 's1', 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, ?, ?, ?, 0, '{}', '{}', ?, ?, ?)`,
    tax,
    shipping,
    total,
    Date.now() - DAY,
    Date.now() - DAY,
    Date.now() - 3 * DAY
  );
  x(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 1, 10000, 10000, 0)`
  );
  x(
    `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', ?, 'completed', ?, ?, ?)`,
    o.provider ?? 'cod',
    total,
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
  /** every account's net (credit - debit), COGS accounts left out */
  const nets = () => {
    const out: Record<string, number> = {};
    for (const r of q(
      `SELECT a.code AS code, COALESCE(SUM(l.credit - l.debit), 0) AS n FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id GROUP BY a.code`
    ))
      if (r.code !== '5000' && r.code !== '1200' && r.n !== 0) out[r.code] = r.n;
    return out;
  };
  const entries = () => q(`SELECT source_id, status FROM journal_entries ORDER BY rowid`);
  /** the return of the only line, completed through the ordinary flow (books its own entry) */
  const returnAll = (method: string, book = false) => {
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
    // the refund event books it (every unit is back: the whole-order event, as live)
    if (book) op('journalRefund', { orderId: 'o1' });
    return returnId;
  };
  /** a refund of a plain amount (provider dashboard): its record, and (control) its ordinary entry */
  const amountRefund = (key: string, amount: number, book: boolean) => {
    x(
      `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES (?, 's1', 'o1', NULL, 'partial_refund_recorded', NULL, ?, ?)`,
      `ev-${key}`,
      JSON.stringify({ refundKey: key, amount }),
      Date.now() - 2 * DAY
    );
    if (book) op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: `refund:${key}`, amount });
  };
  const reverseSaleWhole = () => {
    const sale = q(`SELECT id FROM journal_entries WHERE source_id = 'o1'`)[0].id as string;
    reverseEntry(db, { storeId: 's1', entryId: sale, reason: 'refund applied' });
  };
  /** the defect: the refund entries are absent and the WHOLE sale was reversed instead */
  const breakIt = () => {
    x(
      `DELETE FROM journal_lines WHERE entry_id IN (SELECT id FROM journal_entries WHERE source_id LIKE 'o1:partial:%')`
    );
    x(`DELETE FROM journal_entries WHERE source_id LIKE 'o1:partial:%'`);
    reverseSaleWhole();
  };
  const repair = (extra: Record<string, unknown> = {}) => {
    const dry = op('journalCorrectExcess', { graceMs: 0, ...extra });
    const expect: Record<string, string> = {};
    for (const c of dry.corrections) if (!c.skipped) expect[c.orderId] = c.digest;
    const real = op('journalCorrectExcess', { dryRun: false, graceMs: 0, expect, ...extra });
    return { dry: dry.corrections, real: real.corrections };
  };
  return {
    raw,
    db,
    x,
    q,
    op,
    nets,
    entries,
    returnAll,
    amountRefund,
    breakIt,
    reverseSaleWhole,
    repair,
    total,
  };
}

type Refund = { kind: 'return'; method: string } | { kind: 'amount'; key: string; amount: number };

/** The same refunds, booked the ordinary way (control) and booked the defective way then repaired: the nets must be equal. */
function runCase(opts: Opts, refunds: Refund[], later: Refund[] = []) {
  const control = fixture(opts);
  const broken = fixture(opts);
  for (const r of refunds) {
    if (r.kind === 'return') control.returnAll(r.method, true);
    else control.amountRefund(r.key, r.amount, true);
  }
  for (const r of refunds) {
    if (r.kind === 'return') broken.returnAll(r.method);
    else broken.amountRefund(r.key, r.amount, false);
  }
  broken.breakIt();
  const out = broken.repair();
  for (const r of later) {
    if (r.kind === 'amount') {
      control.amountRefund(r.key, r.amount, true);
      broken.amountRefund(r.key, r.amount, true);
    }
  }
  return { control, broken, out };
}

describe('refund excess repair: the books end as a control order refunded the ordinary way', () => {
  const cases: Array<[string, Opts, Refund[], Refund[]]> = [
    ['cash return, no VAT', {}, [{ kind: 'return', method: 'cash' }], []],
    ['cash return, VAT 14%', { tax: 2240 }, [{ kind: 'return', method: 'cash' }], []],
    [
      'card sale, cash refund, VAT',
      { tax: 2240, provider: 'paymob' },
      [{ kind: 'return', method: 'cash' }],
      [],
    ],
    [
      'card sale, bank transfer refund',
      { provider: 'paymob' },
      [{ kind: 'return', method: 'bank_transfer' }],
      [],
    ],
    ['store credit refund, VAT', { tax: 2240 }, [{ kind: 'return', method: 'store_credit' }], []],
    [
      'cash return, then the rest refunded by amount (later)',
      { tax: 2240 },
      [{ kind: 'return', method: 'cash' }],
      [{ kind: 'amount', key: 'rest', amount: 6000 }],
    ],
    [
      'two amount refunds 5639 then 7001 on 18240 / VAT 2240 (VAT 693 then 860)',
      { tax: 2240, shipping: 6000 },
      [
        { kind: 'amount', key: 'a', amount: 5639 },
        { kind: 'amount', key: 'b', amount: 7001 },
      ],
      [],
    ],
  ];
  it.each(cases)('%s', (_name, opts, refunds, later) => {
    const { control, broken, out } = runCase(opts, refunds, later);
    expect(out.real).toHaveLength(1);
    expect(out.real[0]).toMatchObject({ posted: true });
    expect(broken.nets()).toEqual(control.nets());
    expect(trialBalance(broken.db, 's1').balanced).toBe(true);
    expect(countRefundJournalExcess(broken.db, 's1')).toMatchObject({
      orders: 0,
      unreadable: [],
      truncated: false,
    });
    // a second run finds nothing to do
    expect(broken.repair().real).toEqual([]);
  });

  it('the rounding case books VAT 693 then 860 (not 859), on the original sale total', () => {
    const { broken } = runCase({ tax: 2240 }, [
      { kind: 'amount', key: 'a', amount: 5639 },
      { kind: 'amount', key: 'b', amount: 7001 },
    ]);
    const vat = broken.q(
      `SELECT e.source_id AS id, SUM(l.debit) AS d FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id AND a.code = '2100' WHERE e.source_id LIKE 'o1:partial:%' GROUP BY e.source_id ORDER BY e.rowid`
    );
    expect(vat.map(v => v.d)).toEqual([693, 860]);
  });
});

describe('refund excess repair: what it refuses, and how', () => {
  it('a dry run writes nothing and reports the sale restored plus each refund through its ordinary entry', () => {
    const f = fixture({ tax: 2240 });
    f.returnAll('cash');
    f.breakIt();
    const before = f.entries();
    const r = f.op('journalCorrectExcess', { graceMs: 0 }).corrections[0];
    expect(r).toMatchObject({ orderId: 'o1', posted: false });
    expect(r.lines.length).toBeGreaterThan(0);
    expect(r.rebooked.length).toBeGreaterThan(0);
    expect(r.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(f.entries()).toEqual(before);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(1);
  });

  it('a real run needs the dry run digests, and refuses when the figures changed since', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    expect(() => f.op('journalCorrectExcess', { dryRun: false, graceMs: 0 })).toThrow(/dry run/);
    const notYet = f.op('journalCorrectExcess', { dryRun: false, graceMs: 0, expect: {} });
    expect(notYet.corrections[0]).toMatchObject({ skipped: 'not_in_dry_run', posted: false });
    const stale = f.op('journalCorrectExcess', {
      dryRun: false,
      graceMs: 0,
      expect: { o1: 'deadbeefdeadbeef' },
    });
    expect(stale.corrections[0]).toMatchObject({ skipped: 'changed_since_dry_run', posted: false });
    expect(f.entries().some(e => e.source_id === 'o1:correction')).toBe(false);
    expect(trialBalance(f.db, 's1').balanced).toBe(true);
  });

  it('a refund inside the grace window is left alone (its own event may still be queued)', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    const r = f.op('journalCorrectExcess', {}).corrections[0];
    expect(r).toMatchObject({ skipped: 'return_in_grace_window', posted: false });
  });

  it('a refund event queued during the repair finds its entry and posts nothing', () => {
    const f = fixture();
    const returnId = f.returnAll('cash');
    f.breakIt();
    f.repair();
    const n = f.entries().length;
    f.op('journalPartialReturn', {
      orderId: 'o1',
      refundKey: returnId,
      items: [{ orderItemId: 'i1', quantity: 1 }],
    });
    expect(f.entries().length).toBe(n);
  });

  it('refunds that do not add up to the records are reported, nothing is posted', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    // the payment says 3000 more was refunded than any record the books can book
    f.x(`UPDATE payments SET refunded_amount = 3000 WHERE id = 'pay1'`);
    const r = f.op('journalCorrectExcess', { graceMs: 0 }).corrections[0];
    expect(r).toMatchObject({ skipped: 'refunds_do_not_add_up', posted: false });
    expect(f.entries().some(e => e.source_id === 'o1:correction')).toBe(false);
  });

  it('only the sale-reversed shape is corrected: an order whose excess sits in refund entries is reported, not touched', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    f.x(
      `UPDATE journal_entries SET status = 'posted', reversed_by_id = NULL WHERE source_id = 'o1'`
    );
    f.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'refund:big', amount: 16000 });
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(1);
    const r = f.op('journalCorrectExcess', { graceMs: 0 }).corrections;
    expect(r).toMatchObject([{ orderId: 'o1', skipped: 'sale_not_reversed', posted: false }]);
  });

  it('a sale paid from the customer wallet is reported, not touched', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    f.x(
      `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit) SELECT 'wl', id, 'a2150', 100, 0 FROM journal_entries WHERE source_id = 'o1'`
    );
    const r = f.op('journalCorrectExcess', { graceMs: 0 }).corrections[0];
    expect(r).toMatchObject({ skipped: 'wallet_paid_sale', posted: false });
  });

  it('can be limited to one order', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    expect(f.op('journalCorrectExcess', { orderId: 'other', graceMs: 0 }).corrections).toEqual([]);
    expect(f.op('journalCorrectExcess', { orderId: 'o1', graceMs: 0 }).corrections).toHaveLength(1);
  });

  it('a cancel after the repair takes the restored sale back too (no revenue left standing)', () => {
    const f = fixture();
    f.returnAll('cash');
    f.breakIt();
    f.repair();
    f.x(`UPDATE orders SET status = 'cancelled'`);
    f.op('journalRefund', { orderId: 'o1' });
    expect(f.nets()['4010'] ?? 0).toBe(0);
    expect(f.nets()['4000'] ?? 0).toBe(0);
    expect(trialBalance(f.db, 's1').balanced).toBe(true);
  });
});

describe('the cause is not live: a part refund never reverses the whole sale', () => {
  it('a refund of 10000 recorded as a plain amount leaves the sale standing and the detector clear', () => {
    const f = fixture();
    f.amountRefund('part', 10000, true);
    expect(countRefundJournalExcess(f.db, 's1').orders).toBe(0);
    expect(f.entries().find(e => e.source_id === 'o1')?.status).toBe('posted');
  });
});
