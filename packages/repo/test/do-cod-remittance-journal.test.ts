// Plan 2026-11-14-gateway-payout-postings, journal shape B on the real DO schema (node:sqlite): a courier COD statement import
// posts ONE balanced, idempotent entry in the same section (Rulings PAYOUT-COD-1..4). Accounts are integer piastres.
import { describe, expect, it, vi } from 'vitest';
import { META, openSqlite } from './diff-harness';
import { nodeSqlRunner } from './node-sql';
import { applyStoreSettings } from '../src/rpc/settings';
import { nodeSyncSql } from './node-sync-sql';
import { ensureStockOpsSchema, runStockOp } from '../src/do/stock-ops';
import {
  applyUnappliedCodReceipts,
  postEntry,
  postOrderSaleJournal,
  reverseEntry,
  HEALABLE_ACCOUNT_CODES,
} from '../src/do/ledger';
import { buildCodRemittanceEntry } from '../src/do/payouts-journals';
import { changeOrderStatus } from '../src/do/order-status';
import { codMarkPaidOp } from '../src/do/job-ops-b';
import { COA_TEMPLATE } from '../../../apps/api/src/services/accounting/coa-template';

const SEEDED = ['1000', '1020', '1030', '1200', '2100', '4000', '4010', '5000', '5700'];

function rig(opts: { accounts?: string[]; accounting?: boolean } = {}) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureStockOpsSchema(db);
  for (const s of ['s1', 's2'])
    raw.exec(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('${s}', ${opts.accounting === false ? 0 : 1})`
    );
  for (const s of ['s1', 's2'])
    for (const code of opts.accounts ?? SEEDED)
      raw.exec(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('${s}-${code}', '${s}', '${code}', '${code}', 'asset', 1)`
      );
  // s1: o1 5000 / o2 3000 delivered unpaid COD; o3 4000 already paid by COD (sale posted); o4 cancelled; s2 mirrors o1 with the SAME tracking
  raw.exec(`
    INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES
      ('o1','s1','1','delivered','unpaid',5000,5000,'{}','{}'), ('o2','s1','2','delivered','unpaid',3000,3000,'{}','{}'),
      ('o3','s1','3','delivered','paid',4000,4000,'{}','{}'), ('o4','s1','4','cancelled','unpaid',2000,2000,'{}','{}'),
      ('x1','s2','11','delivered','unpaid',5000,5000,'{}','{}');
    INSERT INTO payments (id, order_id, provider, status, amount) VALUES
      ('p1','o1','cod','cod_pending',5000), ('p2','o2','cod','cod_pending',3000), ('p3','o3','cod','completed',4000),
      ('p4','o4','cod','cod_pending',2000), ('px','x1','cod','cod_pending',5000);
    INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
      ('sh1','s1','o1','bosta','T1','delivered',5000,'{}','{}'), ('sh2','s1','o2','bosta','T2','delivered',3000,'{}','{}'),
      ('sh3','s1','o3','bosta','T3','delivered',4000,'{}','{}'), ('sh4','s1','o4','bosta','T4','delivered',2000,'{}','{}'),
      ('shx','s2','x1','bosta','T1','delivered',5000,'{}','{}');
  `);
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  const op = (store: string, a: Record<string, unknown>) =>
    runStockOp(db, store, 'importCodRemittances', a) as any;
  const op2 = (name: string, a: Record<string, unknown> = {}) =>
    runStockOp(db, 's1', name, a) as any;
  const sale = (store: string, orderId: string) =>
    postOrderSaleJournal(db, { storeId: store, orderId });
  /** net debit of an account over every journal line of a store */
  const bal = (store: string, code: string): number =>
    q(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         JOIN accounts a ON a.id = l.account_id WHERE e.store_id = ? AND a.code = ?`,
      store,
      code
    )[0].b as number;
  const entries = (store: string, source = 'cod_remittance') =>
    q(
      'SELECT * FROM journal_entries WHERE store_id = ? AND source = ? ORDER BY rowid',
      store,
      source
    );
  /** DR = CR on EVERY entry of the store */
  const everyEntryBalanced = (store: string) => {
    const rows = q(
      `SELECT e.id, SUM(l.debit) AS d, SUM(l.credit) AS c FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id WHERE e.store_id = ? GROUP BY e.id`,
      store
    );
    for (const r of rows) expect(r.d, r.id).toBe(r.c);
    return rows.length;
  };
  return { raw, db, q, op, op2, sale, bal, entries, everyEntryBalanced };
}
const row = (t: string, ref: string, gross: number, fee = 0, at = '2026-10-01T00:00:00Z') => ({
  trackingNumber: t,
  lineRef: ref,
  grossAmount: gross,
  feeAmount: fee,
  netAmount: gross - fee,
  remittedAt: new Date(at),
});

describe('COD statement import posts ONE balanced entry (shape B)', () => {
  it('worked example: 2 unpaid delivered orders (5000, 3000) + 1 paid (4000), fees 100/50/40 -> DR 1030 7810, DR 5700 190, CR 1020 8000... and 1020 ties to the order ledger', () => {
    const r = rig();
    r.sale('s1', 'o3'); // already paid by COD: sale DR 1020 4000
    // the statement pays o1, o2 (S3-O7 marks them paid) and remits o3
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T1', 'L1', 5000, 100), row('T2', 'L2', 3000, 50), row('T3', 'L3', 4000, 40)],
    });
    expect(out.settled.map((s: any) => s.orderId).sort()).toEqual(['o1', 'o2']);
    expect(out.journal.posted).toBe(true);
    expect(out.journal).toMatchObject({ fees: 190, applied: 12000, unapplied: 0, lineCount: 3 });
    expect(out.journal.bank).toBe(11810);
    const e = r.entries('s1');
    expect(e).toHaveLength(1);
    expect(e[0].source_id).toMatch(/^cod_import:/);
    expect(r.bal('s1', '1030')).toBe(11810);
    expect(r.bal('s1', '5700')).toBe(190);
    expect(r.bal('s1', '1020')).toBe(4000 - 12000); // o3's sale debit minus the statement credit; o1/o2 sales are posted next
    // the fan-out posts the sale of the two orders the statement paid (here inline): then 1020 is exactly zero
    r.sale('s1', 'o1');
    r.sale('s1', 'o2');
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s1', '2170')).toBe(0);
    expect(r.everyEntryBalanced('s1')).toBeGreaterThan(3);
  });

  it('replaying the same statement posts nothing (no new lines, no new entry, balances unchanged)', () => {
    const r = rig();
    const rows = [row('T1', 'L1', 5000, 100), row('T2', 'L2', 3000)];
    r.op('s1', { carrier: 'bosta', rows });
    const before = {
      n: r.entries('s1').length,
      bank: r.bal('s1', '1030'),
      lines: r.q('SELECT count(*) AS n FROM journal_lines')[0].n,
    };
    const again = r.op('s1', { carrier: 'bosta', rows });
    expect(again.inserted).toBe(0);
    expect(again.journal).toMatchObject({ posted: false, skipped: 'no_new_lines' });
    expect(r.entries('s1')).toHaveLength(before.n);
    expect(r.bal('s1', '1030')).toBe(before.bank);
    expect(r.q('SELECT count(*) AS n FROM journal_lines')[0].n).toBe(before.lines);
  });

  it('a partly new file posts only the new lines, once', () => {
    const r = rig();
    r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000)] });
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T1', 'L1', 5000), row('T2', 'L2', 3000)],
    });
    expect(out.journal).toMatchObject({ posted: true, bank: 3000, lineCount: 1 });
    expect(r.entries('s1')).toHaveLength(2);
  });

  it('unknown tracking and an order that is not paid (cancelled) are recorded in full and credited to 2170, never refused', () => {
    const r = rig();
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T9', 'L9', 700, 20), row('T4', 'L4', 2000)],
    });
    expect(out.inserted).toBe(2);
    expect(out.journal).toMatchObject({
      posted: true,
      bank: 2680,
      fees: 20,
      applied: 0,
      unapplied: 2700,
    });
    expect(r.bal('s1', '2170')).toBe(-2700);
    expect(r.bal('s1', '1020')).toBe(0);
    // every line is traceable: line -> ledger line by ref
    expect(
      r.q(
        `SELECT count(*) AS n FROM cod_remittances c WHERE NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.ref_table = 'cod_remittances' AND l.ref_id = c.id)`
      )[0].n
    ).toBe(0);
  });

  it('a remittance bigger than the order receivable is clamped: 1020 never exceeds what the sale debited, the rest goes to 2170', () => {
    const r = rig();
    r.sale('s1', 'o3'); // 1020 +4000
    const out = r.op('s1', { carrier: 'bosta', rows: [row('T3', 'L3', 4600, 0)] });
    expect(out.journal).toMatchObject({ applied: 4000, unapplied: 600 });
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s1', '2170')).toBe(-600);
    // a later line for the same order: the receivable is spent, everything goes to 2170
    const more = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T3', 'L3b', 100, 0, '2026-10-02T00:00:00Z')],
    });
    expect(more.journal).toMatchObject({ applied: 0, unapplied: 100 });
    expect(r.bal('s1', '1020')).toBe(0);
  });

  it('HELD FOR REVIEW (row 3299): a line is held when it is a suspected duplicate OR any of its cash went to 2170; fully matched lines are not', () => {
    const r = rig();
    r.sale('s1', 'o3'); // o3 paid by COD: receivable 4000
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [
        row('T1', 'L1', 5000, 100), // matches the unpaid delivered o1 in full: NOT held
        row('T2', 'L2', 3000, 50), // matches o2 in full: NOT held
        row('T3', 'L3', 4600, 0), // bigger than o3's open 4000: 600 to 2170: HELD
        row('T4', 'L4', 2000, 40), // a cancelled order: nothing to match, all to 2170: HELD
        row('T9', 'L9', 700, 20), // no such tracking number: all to 2170: HELD
      ],
    });
    expect(out.journal).toMatchObject({
      posted: true,
      applied: 5000 + 3000 + 4000,
      unapplied: 600 + 2000 + 700,
    });
    // the count is exactly the lines with something unapplied (the old rule counted only suspected duplicates: 0 here)
    expect(out.journal.heldForReview).toBe(3);
    expect(out.heldDuplicates).toEqual([]);
    // property: whatever the rows, held = lines with unapplied > 0 (no duplicates in this batch)
    const heldByLedger = r.q(
      `SELECT count(DISTINCT l.ref_id) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id
        WHERE l.ref_table = 'cod_remittances' AND a.code = '2170'`
    )[0].n;
    expect(heldByLedger).toBe(out.journal.heldForReview);
  });

  it('a suspected duplicate is posted as unapplied cash (a real deposit reaches 1030), listed as held, matched or not', () => {
    const r = rig();
    r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100), row('T9', 'L9', 700, 20)] });
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [
        row('T1', 'L1-new-date', 5000, 100, '2026-10-05T00:00:00Z'),
        row('T9', 'L9-new-date', 700, 20, '2026-10-05T00:00:00Z'),
      ],
    });
    expect(out.inserted).toBe(2);
    expect(out.heldDuplicates.map((h: any) => [h.trackingNumber, h.matched])).toEqual([
      ['T1', true],
      ['T9', false],
    ]);
    // the order is already paid and its receivable is spent: all of it is unapplied, none touches the order again
    expect(out.journal).toMatchObject({
      posted: true,
      heldForReview: 2,
      bank: 4900 + 680,
      fees: 120,
      applied: 0,
      unapplied: 5700,
    });
    expect(r.q("SELECT payment_status FROM orders WHERE id = 'o1'")[0].payment_status).toBe('paid');
    expect(r.entries('s1')).toHaveLength(2);
    expect(r.everyEntryBalanced('s1')).toBe(2);
  });

  it('the 1020 credit is capped by the open ledger balance of the order: a partial return already credited 1020', () => {
    const r = rig();
    r.sale('s1', 'o3'); // DR 1020 4000
    // a partial return of 1000 credited 1020 against the order (ref orders), as returns.ts does
    r.raw
      .exec(`INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('ret1','s1','JE-ret1',1,'refund','ret1','posted');
      INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES ('rl1','ret1','s1-1020',0,1000,'orders','o3'),('rl2','ret1','s1-4000',1000,0,'orders','o3')`);
    const out = r.op('s1', { carrier: 'bosta', rows: [row('T3', 'L3', 4000, 0)] });
    expect(out.journal).toMatchObject({ applied: 3000, unapplied: 1000 });
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s1', '2170')).toBe(-1000);
  });

  it('a posting that failed stays pending: the response says so, the next import and the sweeper post it once, nothing twice', () => {
    const r = rig();
    r.raw.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.source = 'cod_remittance' BEGIN SELECT RAISE(ABORT, 'boom'); END`
    );
    const bad = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T1', 'L1', 5000, 100), { ...row('T9', 'LR', 0, 25), netAmount: -25 }],
    });
    expect(bad.journal).toMatchObject({
      posted: false,
      skipped: 'post_failed',
      postingPending: true,
    });
    expect(r.entries('s1')).toHaveLength(0);
    // still failing: the sweeper reports the lines as pending, posts nothing
    expect(r.op2('repostCodRemittances')).toMatchObject({ entries: 0, stillPending: 2 });
    r.raw.exec('DROP TRIGGER boom');
    r.sale('s1', 'o1'); // the post-payment fan-out posts the sale meanwhile: DR 1020 5000
    const fixed = r.op2('repostCodRemittances');
    expect(fixed).toMatchObject({ entries: 1, lines: 2, stillPending: 0 });
    expect(r.entries('s1')).toHaveLength(1);
    // RTO fee 25 and the order line: DR 1030 4900 - 25, DR 5700 125, CR 1020 5000
    expect(r.bal('s1', '1030')).toBe(4875);
    expect(r.bal('s1', '5700')).toBe(125);
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.everyEntryBalanced('s1')).toBeGreaterThan(0);
    // idempotent
    expect(r.op2('repostCodRemittances')).toMatchObject({ entries: 0, lines: 0, stillPending: 0 });
    expect(r.entries('s1')).toHaveLength(1);
  });

  it('the next import retries the lines an earlier import could not post', () => {
    const r = rig();
    r.raw.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.source = 'cod_remittance' AND NEW.source_id LIKE 'cod_import:%' BEGIN SELECT RAISE(ABORT, 'boom'); END`
    );
    r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] });
    r.raw.exec('DROP TRIGGER boom');
    const next = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T2', 'L2', 3000, 50, '2026-10-02T00:00:00Z')],
    });
    expect(next.journal).toMatchObject({ posted: true, bank: 2950 });
    expect(next.reposted).toMatchObject({ entries: 1, lines: 1, stillPending: 0 });
    expect(r.bal('s1', '1030')).toBe(4900 + 2950);
  });

  it('accounting switched on AFTER 3 statement lines exist: nothing posts for them, they are reported (count + total per carrier) once', () => {
    const r = rig({ accounting: false });
    r.op('s1', {
      carrier: 'bosta',
      rows: [row('T9', 'L9', 700, 20), row('T8', 'L8', 300), row('T7', 'L7', 100, 10)],
    });
    r.raw.exec('UPDATE cod_remittances SET created_at = created_at - 100000');
    r.raw.exec(`UPDATE store_config SET accounting_enabled = 1 WHERE store_id = 's1'`);
    const first = r.op2('repostCodRemittances');
    expect(first).toMatchObject({ entries: 0, lines: 0, beforeCutoverChanged: true });
    expect(first.beforeCutover).toEqual([{ carrier: 'bosta', lines: 3, gross: 1100, fee: 30 }]);
    expect(r.entries('s1')).toHaveLength(0);
    // reported once: the same set does not alert again
    expect(r.op2('repostCodRemittances').beforeCutoverChanged).toBe(false);
    // a line created after the cutover posts
    const next = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T6', 'L6', 500, 5, '2026-10-02T00:00:00Z')],
    });
    expect(next.journal).toMatchObject({ posted: true, bank: 495 });
    expect(r.bal('s1', '1030')).toBe(495);
    expect(r.op2('repostCodRemittances')).toMatchObject({ entries: 0, stillPending: 0 });
    expect(r.bal('s1', '1030')).toBe(495);
  });

  it('an order paid before the ledger started that shows up in a later statement: its cash is unapplied (2170), 1020 untouched', () => {
    const r = rig();
    r.raw.exec(`UPDATE payments SET paid_at = 1000, created_at = 1000 WHERE id = 'p3'`); // o3 paid long before, no sale entry
    const out = r.op('s1', { carrier: 'bosta', rows: [row('T3', 'L3', 4000, 0)] });
    expect(out.journal).toMatchObject({ posted: true, applied: 0, unapplied: 4000 });
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s1', '2170')).toBe(-4000);
  });

  it('a pending set bigger than the bound is not starved: 501 lines, the first 500 keep failing, the 501st still posts', () => {
    const r = rig();
    const ins = r.raw.prepare(
      `INSERT INTO cod_remittances (id, store_id, carrier, tracking_number, line_ref, gross_amount, fee_amount, net_amount, remitted_at, source, created_at) VALUES (?, 's1', ?, ?, ?, 100, 0, 100, 1, 'csv', ?)`
    );
    const t0 = Date.now() + 1000;
    for (let i = 0; i < 500; i++) ins.run(`bad${i}`, 'badcarrier', `T${i}`, `B${i}`, t0);
    ins.run('good1', 'goodcarrier', 'TG', 'G1', t0);
    r.raw.exec(
      `CREATE TRIGGER nobad BEFORE INSERT ON journal_entries WHEN NEW.memo LIKE '%badcarrier%' BEGIN SELECT RAISE(ABORT, 'no'); END`
    );
    const run1 = r.op2('repostCodRemittances', { now: t0 });
    expect(run1).toMatchObject({ entries: 0, stillPending: 500 });
    const run2 = r.op2('repostCodRemittances', { now: t0 });
    expect(run2.entries).toBe(1);
    expect(
      r.q("SELECT 1 FROM journal_lines WHERE ref_table = 'cod_remittances' AND ref_id = 'good1'")
    ).toHaveLength(1);
  });

  it('the courier payable is reported when it CHANGES, not every run', () => {
    const r = rig();
    const imp = r.op('s1', {
      carrier: 'bosta',
      rows: [{ ...row('T9', 'LR1', 0, 50), netAmount: -50 }],
    });
    // the import's own re-post pass reports the new open balance once
    expect(imp.reposted.courierPayableChanged).toEqual([{ carrier: 'bosta', amount: 50 }]);
    expect(r.op2('repostCodRemittances').courierPayableChanged).toEqual([]);
    r.op('s1', {
      carrier: 'bosta',
      rows: [{ ...row('T8', 'LR2', 0, 25, '2026-10-02T00:00:00Z'), netAmount: -25 }],
    });
    // the import's own repost already consumed the change; the open total is 75 and the next run reports nothing new
    expect(r.op2('repostCodRemittances').courierPayable).toEqual([
      { carrier: 'bosta', amount: 75 },
    ]);
  });

  it('accounting on -> off -> on: the off period moves the cutover: its lines are reported, its paid order falls to 2170, a new line posts', () => {
    const r = rig();
    const T0 = 1_800_000_000_000;
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(T0);
      r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] }); // on: cutover = T0, posts
      r.raw.exec(`UPDATE store_config SET accounting_enabled = 0 WHERE store_id = 's1'`);
      clock.mockReturnValue(T0 + 1000);
      // off period: the statement pays o2 (S3-O7, paid_at T0+1000) and an unknown parcel arrives; nothing posts
      const off = r.op('s1', {
        carrier: 'bosta',
        rows: [row('T2', 'L2', 3000, 50), row('T9', 'L9', 700, 20)],
      });
      expect(off.journal).toMatchObject({ posted: false, skipped: 'accounting_disabled' });
      r.raw.exec(`UPDATE store_config SET accounting_enabled = 1 WHERE store_id = 's1'`);
      clock.mockReturnValue(T0 + 5000);
      // back on: a new line posts, the two off-period lines are reported not posted
      const next = r.op('s1', {
        carrier: 'bosta',
        rows: [row('T8', 'L8', 500, 5, '2026-10-02T00:00:00Z')],
      });
      expect(next.journal).toMatchObject({ posted: true, bank: 495, unapplied: 500 });
      expect(next.reposted.beforeCutover).toEqual([
        { carrier: 'bosta', lines: 2, gross: 3700, fee: 70 },
      ]);
      expect(next.reposted.beforeCutoverChanged).toBe(true);
      expect(
        r.q(
          "SELECT 1 FROM journal_lines WHERE ref_table = 'cod_remittances' AND ref_id IN (SELECT id FROM cod_remittances WHERE line_ref IN ('L2','L9'))"
        )
      ).toHaveLength(0);
      // a later line for the order paid during the off period: no sale will ever debit 1020, so its cash is unapplied
      clock.mockReturnValue(T0 + 6000);
      const later = r.op('s1', {
        carrier: 'bosta',
        rows: [row('T2', 'L2b', 100, 0, '2026-10-03T00:00:00Z')],
      });
      expect(later.journal).toMatchObject({ posted: true, applied: 0, unapplied: 100 });
      expect(r.bal('s1', '1020')).toBe(-5000); // only the first statement (pre-off), whose sale the fan-out posts
    } finally {
      clock.mockRestore();
    }
  });

  it('a line from before the cutover whose order HAS a posted sale posts; one without a sale is only reported', () => {
    const r = rig();
    r.sale('s1', 'o3'); // sale posted: DR 1020 4000
    r.raw
      .exec(`INSERT INTO cod_remittances (id, store_id, shipment_id, carrier, tracking_number, line_ref, gross_amount, fee_amount, net_amount, remitted_at, source, created_at) VALUES
      ('old-sale','s1','sh3','bosta','T3','OS',4000,0,4000,1,'csv',1), ('old-nosale','s1','sh1','bosta','T1','ON',900,0,900,1,'csv',1)`);
    const res = r.op2('repostCodRemittances');
    expect(res).toMatchObject({ entries: 1, lines: 1 });
    expect(res.beforeCutover).toEqual([{ carrier: 'bosta', lines: 1, gross: 900, fee: 0 }]);
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s1', '1030')).toBe(4000);
  });

  it("two imports in the SAME millisecond: the earlier import's failed line is still re-posted by the next (selection by row, not time)", () => {
    const r = rig();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try {
      r.raw.exec(
        `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.source = 'cod_remittance' AND NEW.source_id LIKE 'cod_import:%' BEGIN SELECT RAISE(ABORT, 'boom'); END`
      );
      r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] });
      r.raw.exec('DROP TRIGGER boom');
      const next = r.op('s1', {
        carrier: 'bosta',
        rows: [row('T2', 'L2', 3000, 50, '2026-10-02T00:00:00Z')],
      });
      expect(next.reposted).toMatchObject({ entries: 1, lines: 1, stillPending: 0 });
      expect(r.bal('s1', '1030')).toBe(4900 + 2950);
    } finally {
      spy.mockRestore();
    }
  });

  it('only an order THIS import just settled gets the no-sale 1020 credit; an order paid earlier with no sale goes to 2170', () => {
    const r = rig();
    // o2: paid by hand a while ago, no sale entry, no payment in this import
    r.raw.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = 'o2'`);
    r.raw.exec(
      `UPDATE payments SET status = 'completed', paid_at = ${Date.now() + 1000} WHERE id = 'p2'`
    );
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T1', 'L1', 5000, 100), row('T2', 'L2', 3000, 50)],
    });
    expect(out.settled.map((s: any) => s.orderId)).toEqual(['o1']);
    // o1 (settled now) -> 1020 5000; o2 (no sale, not settled now) -> 2170 3000
    expect(out.journal).toMatchObject({ applied: 5000, unapplied: 3000 });
    expect(r.bal('s1', '1020')).toBe(-5000);
    expect(r.bal('s1', '2170')).toBe(-3000);
  });

  it('toggling accounting off through the settings write records the off period: off -> on with NO import -> a gap-paid order goes to 2170', () => {
    const r = rig();
    const T0 = 1_800_000_000_000;
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(T0);
      r.op('s1', { carrier: 'bosta', rows: [row('T9', 'L9', 100)] }); // cutover T0
      // the DO settings write (applyStoreSettings) sets accounting_enabled = 0
      const meta = META as never;
      applyStoreSettings(nodeSqlRunner(r.raw), meta, 's1', { accountingEnabled: false });
      expect(r.q("SELECT value FROM do_flags WHERE name = 'cod_ledger_off'")[0].value).toBe(1);
      applyStoreSettings(nodeSqlRunner(r.raw), meta, 's1', { accountingEnabled: true });
      // the gap: o2 paid (no sale entry), no import saw the off period
      r.raw.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = 'o2'`);
      r.raw.exec(
        `UPDATE payments SET status = 'completed', paid_at = ${T0 + 1000} WHERE id = 'p2'`
      );
      clock.mockReturnValue(T0 + 5000);
      const out = r.op('s1', {
        carrier: 'bosta',
        rows: [row('T2', 'L2', 3000, 0, '2026-10-02T00:00:00Z')],
      });
      expect(out.journal).toMatchObject({ applied: 0, unapplied: 3000 });
      expect(r.bal('s1', '1020')).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });

  it('a REVERSED sale does not count as a sale: its line is not postable by the pre-cutover rule', () => {
    const r = rig();
    r.sale('s1', 'o3');
    const e = r.q("SELECT id FROM journal_entries WHERE source = 'order' AND source_id = 'o3'")[0];
    reverseEntry(r.db, { storeId: 's1', entryId: e.id as string });
    r.raw.exec(`UPDATE journal_entries SET status = 'reversed' WHERE id = '${e.id}'`);
    r.raw.exec(
      `INSERT INTO cod_remittances (id, store_id, shipment_id, carrier, tracking_number, line_ref, gross_amount, fee_amount, net_amount, remitted_at, source, created_at) VALUES ('old-rev','s1','sh3','bosta','T3','OR',4000,0,4000,1,'csv',1)`
    );
    const res = r.op2('repostCodRemittances');
    expect(res).toMatchObject({ entries: 0 });
    expect(res.beforeCutover).toEqual([{ carrier: 'bosta', lines: 1, gross: 4000, fee: 0 }]);
  });

  it('a refused parcel (gross 0, fee 25, net -25) is booked and nets inside the batch: DR 1030 875, DR 5700 125, CR 2170/1020 1000', () => {
    const r = rig();
    r.sale('s1', 'o3');
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T3', 'L3', 1000, 100), { ...row('T9', 'LRTO', 0, 25), netAmount: -25 }],
    });
    expect(out.inserted).toBe(2);
    expect(out.journal).toMatchObject({
      posted: true,
      bank: 875,
      fees: 125,
      applied: 1000,
      unapplied: 0,
    });
    expect(
      r.q("SELECT net_amount FROM cod_remittances WHERE line_ref = 'LRTO'")[0].net_amount
    ).toBe(-25);
    expect(r.everyEntryBalanced('s1')).toBeGreaterThan(1);
  });

  it('a batch whose net is negative posts its shortfall to 2180 Courier Payable: 3 refused parcels, fee 50 each -> DR 5700 150, CR 2180 150', () => {
    const r = rig();
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: ['T7', 'T8', 'T9'].map((t, i) => ({ ...row(t, `LRTO${i}`, 0, 50), netAmount: -50 })),
    });
    expect(out.inserted).toBe(3);
    expect(out.journal).toMatchObject({
      posted: true,
      bank: 0,
      fees: 150,
      payable: 150,
      applied: 0,
      unapplied: 0,
    });
    expect(r.bal('s1', '5700')).toBe(150);
    expect(r.bal('s1', '2180')).toBe(-150);
    expect(r.bal('s1', '1030')).toBe(0); // the bank is never credited for money that has not left it
    expect(r.everyEntryBalanced('s1')).toBe(1);
    // visible: the sweeper lists the carrier with an open payable balance
    expect(r.op2('repostCodRemittances').courierPayable).toEqual([
      { carrier: 'bosta', amount: 150 },
    ]);
  });

  it('a mixed batch nets: gross 100 fee 100 + refused fee 225 -> net -225, DR 5700 325, CR 1020 100, CR 2180 225', () => {
    const r = rig();
    r.sale('s1', 'o3');
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('T3', 'L3', 100, 100), { ...row('T9', 'LRTO', 0, 225), netAmount: -225 }],
    });
    // gross 100 fee 100 net 0, RTO net -225: batch net -225 -> DR 5700 325, CR 1020 100, CR 2180 225
    expect(out.journal).toMatchObject({
      posted: true,
      bank: 0,
      fees: 325,
      applied: 100,
      payable: 225,
    });
    expect(r.everyEntryBalanced('s1')).toBeGreaterThan(1);
  });

  it('a negative-net batch held by an earlier release (lines, no entry) is picked up by the sweeper', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO cod_remittances (id, store_id, carrier, tracking_number, line_ref, gross_amount, fee_amount, net_amount, remitted_at, source, created_at) VALUES ('held1','s1','bosta','T9','LH',0,50,-50,1,'csv',${Date.now() + 1000})`
    );
    expect(r.op2('repostCodRemittances')).toMatchObject({
      entries: 1,
      lines: 1,
      courierPayable: [{ carrier: 'bosta', amount: 50 }],
    });
    expect(r.bal('s1', '2180')).toBe(-50);
    expect(r.op2('repostCodRemittances')).toMatchObject({ entries: 0 });
  });

  it('a negative net with cash collected is still a bad row', () => {
    const r = rig();
    expect(() =>
      r.op('s1', { carrier: 'bosta', rows: [{ ...row('T1', 'L1', 100, 200), netAmount: -100 }] })
    ).toThrow();
  });

  it('accounting off: lines are booked, no entry', () => {
    const r = rig({ accounting: false });
    const out = r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000)] });
    expect(out.inserted).toBe(1);
    expect(out.journal).toMatchObject({ posted: false, skipped: 'accounting_disabled' });
    expect(r.q('SELECT count(*) AS n FROM journal_entries')[0].n).toBe(0);
  });

  it('a chart that lacks 1020 / 1030 / 5700 / 2170 is healed, the import does not abort', () => {
    const r = rig({ accounts: ['1000'] });
    const out = r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] });
    expect(out.journal.posted).toBe(true);
    expect(
      r
        .q(
          "SELECT code FROM accounts WHERE store_id = 's1' AND code IN ('1020','1030','5700','2170') ORDER BY code"
        )
        .map(a => a.code)
    ).toEqual(['1020', '1030', '2170', '5700']);
  });

  it('a failure inside the posting is reported, the import and its lines stand', () => {
    const r = rig();
    r.raw.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.source = 'cod_remittance' BEGIN SELECT RAISE(ABORT, 'boom'); END`
    );
    const out = r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] });
    expect(out.inserted).toBe(1);
    expect(out.journal).toMatchObject({ posted: false, skipped: 'post_failed' });
    expect(r.q('SELECT count(*) AS n FROM cod_remittances')[0].n).toBe(1);
    expect(r.q("SELECT payment_status FROM orders WHERE id = 'o1'")[0].payment_status).toBe('paid');
  });

  it('two stores: the import into s1 never reads or posts into s2 (same carrier + tracking T1 exists in both)', () => {
    const r = rig();
    r.op('s1', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] });
    expect(r.q("SELECT payment_status FROM orders WHERE id = 'x1'")[0].payment_status).toBe(
      'unpaid'
    );
    expect(r.q("SELECT count(*) AS n FROM journal_entries WHERE store_id = 's2'")[0].n).toBe(0);
    expect(r.q("SELECT count(*) AS n FROM cod_remittances WHERE store_id = 's2'")[0].n).toBe(0);
    // s1's entry touches only s1 accounts
    expect(
      r.q(
        `SELECT DISTINCT a.store_id AS s FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.source = 'cod_remittance'`
      )
    ).toEqual([{ s: 's1' }]);
    expect(r.bal('s2', '1030')).toBe(0);
    // and the same line_ref imported by s2 is its own line + entry
    const b = r.op('s2', { carrier: 'bosta', rows: [row('T1', 'L1', 5000, 100)] });
    expect(b.inserted).toBe(1);
    expect(r.entries('s2')).toHaveLength(1);
  });

  it('a wrongly imported batch reverses cleanly (the new source passes the CHECK): every balance returns to zero', () => {
    const r = rig();
    r.op('s1', { carrier: 'bosta', rows: [row('T9', 'L9', 700, 20)] });
    const e = r.entries('s1')[0];
    const rev = reverseEntry(r.db, { storeId: 's1', entryId: e.id as string });
    expect(rev.reversed).toBe(true);
    for (const c of ['1030', '5700', '2170', '1020']) expect(r.bal('s1', c)).toBe(0);
    expect(r.entries('s1')).toHaveLength(2);
    expect(r.everyEntryBalanced('s1')).toBe(2);
  });
});

describe('buildCodRemittanceEntry (pure)', () => {
  it('DR = CR, integers, no zero lines, for 1000 random batches', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    let accepted = 0;
    for (let i = 0; i < 1000; i++) {
      const lines = Array.from({ length: 1 + rnd(8) }, (_, k) => {
        const gross = rnd(3) === 0 ? 0 : rnd(100000);
        const fee = Math.min(rnd(5000), gross + 5000);
        const g = gross === 0 ? 0 : gross;
        const f = g === 0 ? rnd(300) : Math.min(fee, g);
        return { remittanceId: `r${k}`, gross: g, fee: f, net: g - f, applied: rnd(g + 1000) };
      });
      const plan = buildCodRemittanceEntry(lines);
      if (!plan.ok) {
        expect(plan.reason).toBe('zero_batch');
        continue;
      }
      accepted++;
      const dr = plan.lines.reduce((s, l) => s + l.debit, 0);
      const cr = plan.lines.reduce((s, l) => s + l.credit, 0);
      expect(dr).toBe(cr);
      for (const l of plan.lines) {
        expect(Number.isSafeInteger(l.debit + l.credit)).toBe(true);
        expect(l.debit + l.credit).toBeGreaterThan(0);
        expect(l.debit > 0 !== l.credit > 0).toBe(true);
      }
      expect(plan.applied + plan.unapplied).toBe(lines.reduce((s, l) => s + l.gross, 0));
    }
    // the seed is fixed: 994 of the 1000 batches carry money (the other 6 are all-zero lines), so a plan that refuses cannot pass
    expect(accepted).toBe(994);
  });
  it('an applied amount above gross is clamped to gross', () => {
    const p = buildCodRemittanceEntry([
      { remittanceId: 'a', gross: 100, fee: 0, net: 100, applied: 999 },
    ]);
    expect(p).toMatchObject({ ok: true, applied: 100, unapplied: 0 });
  });
});

describe('account template parity', () => {
  it('the DO heal rows equal the COA_TEMPLATE rows for every code they share (name, Arabic name, type)', () => {
    for (const code of ['1020', '1030', '2170', '2180', '5700', '5810', '5920']) {
      const t = COA_TEMPLATE.find(x => x.code === code)!;
      expect(HEALABLE_ACCOUNT_CODES[code], code).toEqual({
        nameEn: t.nameEn,
        nameAr: t.nameAr,
        type: t.type,
      });
    }
  });
});

describe('a courier receipt parked on 2170 is applied once the order is paid (statement BEFORE delivery)', () => {
  /** a shipped, unpaid COD order with its out-for-delivery shipment (the statement does not pay it: not delivered yet) */
  const shipped = (r: ReturnType<typeof rig>, total = 16000) =>
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address)
        VALUES ('u1','s1','91','shipped','unpaid',${total},${total},'{}','{}');
      INSERT OR IGNORE INTO products (id, store_id, name, slug, price, inventory, track_inventory) VALUES ('pu1','s1','Abaya','abaya-u',16000,10,0);
      INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total)
        VALUES ('iu1','u1','pu1','Abaya',1,${total},${total});
      INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('pu1','u1','cod','cod_pending',${total});
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address)
        VALUES ('shu1','s1','u1','bosta','TU1','out_for_delivery',${total},'{}','{}');`);
  const deliver = (r: ReturnType<typeof rig>) =>
    changeOrderStatus(r.db, { storeId: 's1', orderId: 'u1', status: 'delivered' });
  const open = (r: ReturnType<typeof rig>) =>
    r.op('s1', { carrier: 'bosta', rows: [row('TU1', 'LU1', 16000, 1500)] });
  const balances = (r: ReturnType<typeof rig>) => ({
    b1020: r.bal('s1', '1020'),
    b1030: r.bal('s1', '1030'),
    b2170: r.bal('s1', '2170'),
  });

  it('statement first: parked on 2170; delivery + sale clears 2170 against 1020 exactly once, entries balance', () => {
    const r = rig();
    shipped(r);
    const out = open(r);
    expect(out.settled).toEqual([]);
    expect(out.journal).toMatchObject({ unapplied: 16000, applied: 0 });
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: -16000 });
    expect(r.q("SELECT payment_status FROM orders WHERE id = 'u1'")[0].payment_status).toBe(
      'unpaid'
    ); // not paid before delivery: by design
    deliver(r);
    const sale = r.sale('s1', 'u1') as any;
    expect(sale).toMatchObject({ posted: true, codReceiptApplied: 16000 });
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    r.everyEntryBalanced('s1');
    const applyEntries = r.entries('s1').filter(e => String(e.source_id).startsWith('cod_apply:'));
    expect(applyEntries).toHaveLength(1);
    // the same event twice: sale again, re-import the same file
    expect((r.sale('s1', 'u1') as any).codReceiptApplied).toBeUndefined();
    const again = open(r);
    expect(again).toMatchObject({ inserted: 0, receiptsApplied: [] });
    expect(again.journal).toMatchObject({ posted: false, skipped: 'no_new_lines' });
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(r.entries('s1').filter(e => String(e.source_id).startsWith('cod_apply:'))).toHaveLength(
      1
    );
  });

  it('delivery first, statement second is unchanged: the statement credits 1020 directly, no apply entry', () => {
    const r = rig();
    shipped(r);
    deliver(r);
    r.raw.exec("UPDATE shipments SET status = 'delivered' WHERE id = 'shu1'");
    r.sale('s1', 'u1');
    expect(balances(r)).toEqual({ b1020: 16000, b1030: 0, b2170: 0 });
    const out = open(r);
    expect(out.journal).toMatchObject({ applied: 16000, unapplied: 0 });
    expect(out.receiptsApplied).toEqual([]);
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(r.entries('s1').filter(e => String(e.source_id).startsWith('cod_apply:'))).toHaveLength(
      0
    );
    r.everyEntryBalanced('s1');
  });

  it('statement first, then Mark paid (single, and the same order again): applied once', () => {
    const r = rig();
    shipped(r);
    open(r);
    const first = codMarkPaidOp(r.db, 's1', { orderIds: ['u1'] });
    expect(first.updated).toHaveLength(1);
    expect((r.sale('s1', 'u1') as any).codReceiptApplied).toBe(16000);
    expect(codMarkPaidOp(r.db, 's1', { orderIds: ['u1'] }).updated).toEqual([]);
    r.sale('s1', 'u1');
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    r.everyEntryBalanced('s1');
  });

  it('a sale posted before the apply existed: re-importing the file heals it, the detector (read-only) lists it first', () => {
    const r = rig();
    shipped(r);
    open(r);
    deliver(r);
    // the pre-fix state: the sale entry exists, nothing applied the parked receipt
    r.raw.exec(`
      INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('sale-u1','s1','JE-X',1,'order','u1','posted');
      INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES
        ('sl-a','sale-u1','s1-1020',16000,0,'orders','u1'), ('sl-b','sale-u1','s1-4000',0,16000,'orders','u1');`);
    expect(balances(r)).toEqual({ b1020: 16000, b1030: 14500, b2170: -16000 });
    const lines = () => r.q('SELECT count(*) AS n FROM journal_lines')[0].n;
    const before = lines();
    const det = r.op2('codUnappliedReceipts');
    expect(det).toEqual({
      orders: [{ orderId: 'u1', unapplied: 16000, open: 16000, apply: 16000 }],
      total: 16000,
      truncated: false,
    });
    expect(lines()).toBe(before); // read-only
    const again = open(r);
    expect(again.receiptsApplied).toEqual([{ orderId: 'u1', amount: 16000 }]);
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(r.op2('codUnappliedReceipts').orders).toEqual([]);
    expect(open(r).receiptsApplied).toEqual([]);
    r.everyEntryBalanced('s1');
  });

  it('amount mismatch: lower statement applies the statement amount only; higher applies the receivable only, the rest stays on 2170', () => {
    const low = rig();
    shipped(low);
    low.op('s1', { carrier: 'bosta', rows: [row('TU1', 'LU1', 10000, 0)] });
    deliver(low);
    expect((low.sale('s1', 'u1') as any).codReceiptApplied).toBe(10000);
    expect(low.bal('s1', '1020')).toBe(6000); // the courier still owes 60.00 on this order
    expect(low.bal('s1', '2170')).toBe(0);
    low.everyEntryBalanced('s1');

    const high = rig();
    shipped(high);
    high.op('s1', { carrier: 'bosta', rows: [row('TU1', 'LU1', 20000, 0)] });
    deliver(high);
    expect((high.sale('s1', 'u1') as any).codReceiptApplied).toBe(16000);
    expect(high.bal('s1', '1020')).toBe(0); // never past zero
    expect(high.bal('s1', '2170')).toBe(-4000); // the excess stays visible
    high.sale('s1', 'u1');
    expect(high.bal('s1', '2170')).toBe(-4000);
    high.everyEntryBalanced('s1');
  });

  it('a suspected duplicate line is never applied; accounting off posts nothing; store 2 is untouched', () => {
    const r = rig();
    shipped(r);
    r.op('s1', { carrier: 'bosta', rows: [row('TU1', 'LU1', 16000, 1500)] });
    r.op('s1', {
      carrier: 'bosta',
      rows: [row('TU1', 'LU2', 16000, 1500, '2026-10-02T00:00:00Z')],
    });
    expect(r.bal('s1', '2170')).toBe(-32000);
    deliver(r);
    r.sale('s1', 'u1');
    expect(r.bal('s1', '2170')).toBe(-16000); // the duplicate stays for review
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s2', '2170')).toBe(0);
  });

  const failApply = (r: ReturnType<typeof rig>) =>
    r.raw.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.source_id LIKE 'cod_apply:%' BEGIN SELECT RAISE(ABORT, 'boom'); END`
    );

  it('a failing apply never aborts the sale posting: the sale posts, the error is returned; the next call applies', () => {
    const r = rig();
    shipped(r);
    open(r);
    deliver(r);
    failApply(r);
    const sale = r.sale('s1', 'u1') as any;
    expect(sale).toMatchObject({ posted: true, entries: 1, codReceiptApplyError: 'UNKNOWN' });
    expect(balances(r)).toEqual({ b1020: 16000, b1030: 14500, b2170: -16000 }); // sale stands, receipt stays parked
    r.raw.exec('DROP TRIGGER boom');
    expect((r.sale('s1', 'u1') as any).codReceiptApplied).toBe(16000);
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
  });

  it('a failing apply inside a statement import does not abort it: every line is booked, the error is reported', () => {
    const r = rig();
    shipped(r);
    open(r);
    deliver(r);
    r.raw.exec(`
      INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('sale-u1','s1','JE-X',1,'order','u1','posted');
      INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES
        ('sl-a','sale-u1','s1-1020',16000,0,'orders','u1'), ('sl-b','sale-u1','s1-4000',0,16000,'orders','u1');`);
    failApply(r);
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [row('TU1', 'LU1', 16000, 1500), row('T9', 'L9', 700, 0)],
    });
    expect(out.inserted).toBe(1); // LU1 was already booked, L9 is new and booked
    expect(out.receiptsApplied).toEqual([]);
    expect(out.receiptApplyErrors).toEqual([{ orderId: 'u1', code: 'UNKNOWN' }]);
    expect(r.q("SELECT 1 FROM cod_remittances WHERE line_ref = 'L9'")).toHaveLength(1);
  });

  it('the apply is deferred on request (so pre-sale refunds replay first) and then applies on the next call', () => {
    const r = rig();
    shipped(r);
    open(r);
    deliver(r);
    const first = postOrderSaleJournal(r.db, {
      storeId: 's1',
      orderId: 'u1',
      deferCodApply: true,
    }) as any;
    expect(first.codReceiptApplied).toBeUndefined();
    expect(balances(r)).toEqual({ b1020: 16000, b1030: 14500, b2170: -16000 });
    expect((r.sale('s1', 'u1') as any).codReceiptApplied).toBe(16000);
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
  });

  it('real 36-char uuid ids work end to end (apply key, plan queries)', () => {
    const r = rig();
    const U = {
      o: '3f2b8c1e-5d4a-4e7b-9a10-1c2d3e4f5a6b',
      p: '4a3c9d2f-6e5b-4f8c-8b21-2d3e4f5a6b7c',
      s: '5b4dae3a-7f6c-409d-9c32-3e4f5a6b7c8d',
    };
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES ('${U.o}','s1','92','shipped','unpaid',16000,16000,'{}','{}');
      INSERT OR IGNORE INTO products (id, store_id, name, slug, price, inventory, track_inventory) VALUES ('pu1','s1','Abaya','abaya-u',16000,10,0);
      INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES ('iu2','${U.o}','pu1','Abaya',1,16000,16000);
      INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('${U.p}','${U.o}','cod','cod_pending',16000);
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('${U.s}','s1','${U.o}','bosta','TU2','out_for_delivery',16000,'{}','{}');`);
    r.op('s1', { carrier: 'bosta', rows: [row('TU2', 'LU9', 16000, 1500)] });
    changeOrderStatus(r.db, { storeId: 's1', orderId: U.o, status: 'delivered' });
    expect((r.sale('s1', U.o) as any).codReceiptApplied).toBe(16000);
    expect(r.entries('s1').some(e => String(e.source_id).startsWith(`cod_apply:${U.o}:`))).toBe(
      true
    );
    expect(balances(r)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
  });

  it('detector truncated is true only when more than `limit` orders qualify', () => {
    const r = rig();
    shipped(r);
    open(r);
    deliver(r);
    r.raw.exec(`
      INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('sale-u1','s1','JE-X',1,'order','u1','posted');
      INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES
        ('sl-a','sale-u1','s1-1020',16000,0,'orders','u1'), ('sl-b','sale-u1','s1-4000',0,16000,'orders','u1');`);
    expect(r.op2('codUnappliedReceipts', { limit: 1 })).toMatchObject({ truncated: false });
    expect(r.op2('codUnappliedReceipts', { limit: 1 }).orders).toHaveLength(1);
  });
});

describe('inner guards behind the undo / sweep (rule 17, rule 19)', () => {
  it('reverseEntry refuses an entry that belongs to another store and changes nothing', () => {
    const r = rig();
    const imp = r.op('s1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'T1',
          lineRef: 'L1',
          grossAmount: 5000,
          feeAmount: 100,
          netAmount: 4900,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    const before = r.entries('s1').length;
    expect(() => reverseEntry(r.db, { storeId: 's2', entryId: imp.journal.entryId })).toThrow(
      /not found/i
    );
    expect(
      r.q('SELECT status FROM journal_entries WHERE id = ?', imp.journal.entryId)[0].status
    ).toBe('posted');
    expect(r.entries('s1').length).toBe(before);
  });

  it('applyUnappliedCodReceipts posts nothing while accounting is off, and applies once it is on again', () => {
    const r = rig();
    // a receipt parked on 2170 (unknown parcel), then pointed at o1's shipment; o1 is paid and its sale posts WITHOUT the apply
    r.op('s1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'T99',
          lineRef: 'LP',
          grossAmount: 5000,
          feeAmount: 0,
          netAmount: 5000,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    r.raw.exec(`UPDATE cod_remittances SET shipment_id = 'sh1' WHERE line_ref = 'LP'`);
    r.raw.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = 'o1'`);
    r.raw.exec(`UPDATE payments SET status = 'completed', paid_at = 1 WHERE id = 'p1'`);
    postOrderSaleJournal(r.db, { storeId: 's1', orderId: 'o1', deferCodApply: true });
    expect(r.bal('s1', '2170')).toBe(-5000);
    r.raw.exec(`UPDATE store_config SET accounting_enabled = 0 WHERE store_id = 's1'`);
    expect(applyUnappliedCodReceipts(r.db, { storeId: 's1', orderId: 'o1' })).toEqual({
      applied: 0,
    });
    expect(r.bal('s1', '2170')).toBe(-5000);
    r.raw.exec(`UPDATE store_config SET accounting_enabled = 1 WHERE store_id = 's1'`);
    expect(applyUnappliedCodReceipts(r.db, { storeId: 's1', orderId: 'o1' }).applied).toBe(5000);
    expect(r.bal('s1', '2170')).toBe(0);
  });

  // A part refund reversed the whole sale and `correctRefundExcess` restored it as `<orderId>:correction`: the sale that STANDS is
  // the correction, so the COD readers (receipt apply, statement import, the unposted-lines check) must accept it (store#1492).
  const reverseThenRestore = (r: ReturnType<typeof rig>, orderId: string) => {
    const sale = r.q(
      `SELECT id FROM journal_entries WHERE store_id = 's1' AND source = 'order' AND source_id = ?`,
      orderId
    )[0].id as string;
    const lines = r.q(
      `SELECT account_id, debit, credit FROM journal_lines WHERE entry_id = ? ORDER BY rowid`,
      sale
    );
    reverseEntry(r.db, { storeId: 's1', entryId: sale, reason: 'refund applied' });
    postEntry(r.db, {
      storeId: 's1',
      source: 'order',
      sourceId: `${orderId}:correction`,
      lines: lines.map(l => ({
        accountId: l.account_id as string,
        debit: l.debit as number,
        credit: l.credit as number,
        refTable: 'orders',
        refId: orderId,
      })),
    });
  };

  it('a courier receipt parked on 2170 applies to 1020 for an order whose sale was reversed and restored', () => {
    const r = rig();
    r.op('s1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'T99',
          lineRef: 'LP',
          grossAmount: 5000,
          feeAmount: 0,
          netAmount: 5000,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    r.raw.exec(`UPDATE cod_remittances SET shipment_id = 'sh1' WHERE line_ref = 'LP'`);
    r.raw.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = 'o1'`);
    r.raw.exec(`UPDATE payments SET status = 'completed', paid_at = 1 WHERE id = 'p1'`);
    postOrderSaleJournal(r.db, { storeId: 's1', orderId: 'o1', deferCodApply: true });
    reverseThenRestore(r, 'o1');
    expect(r.bal('s1', '2170')).toBe(-5000);
    expect(applyUnappliedCodReceipts(r.db, { storeId: 's1', orderId: 'o1' }).applied).toBe(5000);
    expect(r.bal('s1', '2170')).toBe(0);
    expect(r.bal('s1', '1020')).toBe(0);
  });

  it('a statement line for an order whose sale was reversed and restored credits 1020, not 2170', () => {
    const r = rig();
    r.sale('s1', 'o3');
    reverseThenRestore(r, 'o3');
    expect(r.bal('s1', '1020')).toBe(4000);
    const out = r.op('s1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'T3',
          lineRef: 'L3',
          grossAmount: 4000,
          feeAmount: 0,
          netAmount: 4000,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    expect(out.journal).toMatchObject({ applied: 4000, unapplied: 0 });
    expect(r.bal('s1', '1020')).toBe(0);
    expect(r.bal('s1', '2170')).toBe(0);
  });
});
