import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc, splitSql } from '@ebda-src/repo';
import { STORE_MIGRATIONS } from '@ebda-src/cf-schema';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Plan 2026-11-14-gateway-payout-postings, journal shape B, on REAL workerd (StoreDO SQLite): a courier COD statement import
// posts ONE balanced entry in the import's own section; a replay posts nothing; the clearing account ties to the order
// ledger; two stores never mix; and migration 0007 (the journal_entries CHECK rebuild) keeps every ledger row on workerd.
// No Postgres is reachable from a StoreDO (it has no relational client at all): the HTTP-level zero-reach probe is in
// workers-test/cod-statement-journal.test.ts.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.stockOp(store, name, encodeRpc(args))) as Answer;
const val = <T>(a: Answer): T => {
  if (!a.ok) throw new Error(`op failed: ${a.code}`);
  return decodeRpc<T>(a.json);
};
const mop = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const sql = <T = Record<string, unknown>>(stub: Stub, text: string, ...p: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]);

const CODES = ['1000', '1020', '1030', '1200', '2100', '4000', '4010', '5000', '5700'];
const row = (t: string, ref: string, gross: number, fee = 0) => ({
  trackingNumber: t,
  lineRef: ref,
  grossAmount: gross,
  feeAmount: fee,
  netAmount: gross - fee,
  remittedAt: new Date('2026-10-01T00:00:00Z'),
});

async function seed(store: string, orderBase: number) {
  const stub = stubFor(store);
  await op(stub, store, 'setProduct', { productId: 'nope', quantity: 0 }); // binds the store
  await runInDurableObject(stub, (_i, state) => {
    const x = (q: string, ...p: unknown[]) => state.storage.sql.exec(q, ...p);
    x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, store);
    for (const code of CODES)
      x(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, 'asset', 1)`,
        `${store}-${code}`,
        store,
        code,
        code
      );
    for (const [i, total] of [5000, 3000].entries()) {
      const o = `${store}-o${i}`;
      x(
        `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES (?, ?, ?, 'delivered', 'unpaid', ?, ?, '{}', '{}')`,
        o,
        store,
        String(orderBase + i),
        total,
        total
      );
      x(
        `INSERT INTO payments (id, order_id, provider, status, amount) VALUES (?, ?, 'cod', 'cod_pending', ?)`,
        `${store}-p${i}`,
        o,
        total
      );
      x(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES (?, ?, ?, 'bosta', ?, 'delivered', ?, '{}', '{}')`,
        `${store}-sh${i}`,
        store,
        o,
        `T${i + 1}`,
        total
      );
    }
  });
  return stub;
}
const bal = async (stub: Stub, store: string, code: string) =>
  (
    await sql<{ b: number }>(
      stub,
      `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.store_id = ? AND a.code = ?`,
      store,
      code
    )
  )[0].b;

describe('COD statement journal on workerd', () => {
  it('the answer of an import never lists a posted line as "before the ledger", also after the cutover moved', async () => {
    const store = 'cod-j-label';
    const s = await seed(store, 300);
    const send = async (...rows: object[]) =>
      val<any>(await op(s, store, 'importCodRemittances', { carrier: 'bosta', rows }));
    // an order's line, a line for an unknown parcel and a fee without cash: all posted, none reported as older
    const first = await send(
      row('T1', 'L1', 5000, 100),
      row('T9', 'L9', 700),
      row('T8', 'L8', 0, 30)
    );
    expect(first.journal).toMatchObject({ posted: true, lineCount: 3 });
    expect(first.reposted).toMatchObject({ beforeCutover: [], beforeCutoverChanged: false });

    // accounting off (one line recorded, not posted), then on again: the cutover is now later than every line above
    const accounting = (on: number) =>
      sql(s, `UPDATE store_config SET accounting_enabled = ? WHERE store_id = ?`, on, store);
    await accounting(0);
    await send(row('T7', 'L7', 900));
    await accounting(1);
    await new Promise(r => setTimeout(r, 5));
    const later = await send(row('T6', 'L6', 400));
    expect(later.journal).toMatchObject({ posted: true, lineCount: 1 });
    expect(later.reposted).toMatchObject({
      entries: 0,
      beforeCutover: [{ carrier: 'bosta', lines: 1, gross: 900, fee: 0 }],
    });
  });

  it('posts one balanced entry, replay posts nothing, two stores never mix', async () => {
    const a = await seed('cod-j-a', 100);
    const b = await seed('cod-j-b', 200);
    const out = val<any>(
      await op(a, 'cod-j-a', 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T1', 'L1', 5000, 100), row('T2', 'L2', 3000, 50), row('T9', 'L9', 700, 20)],
      })
    );
    expect(out.settled).toHaveLength(2);
    // orders 0/1 applied to 1020 (8000), the unknown tracking to 2170 (700); bank 7850+680, fees 170
    expect(out.journal).toMatchObject({
      posted: true,
      bank: 8530,
      fees: 170,
      applied: 8000,
      unapplied: 700,
    });
    expect(await bal(a, 'cod-j-a', '1030')).toBe(8530);
    expect(await bal(a, 'cod-j-a', '5700')).toBe(170);
    expect(await bal(a, 'cod-j-a', '1020')).toBe(-8000);
    expect(await bal(a, 'cod-j-a', '2170')).toBe(-700);
    const bal2 = await sql<{ id: string; d: number; c: number }>(
      a,
      `SELECT e.id, SUM(l.debit) AS d, SUM(l.credit) AS c FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id GROUP BY e.id`
    );
    expect(bal2).toHaveLength(1);
    expect(bal2[0].d).toBe(bal2[0].c);

    // the order/created fan-out posts the two sales (what Inngest does in production): 1020 ties to zero
    for (const [i, total] of [5000, 3000].entries())
      await runInDurableObject(
        a,
        (_i, s) =>
          s.storage.sql.exec(
            `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES (?, 'cod-j-a', ?, 1, 'order', ?, 'posted')`,
            `sale${i}`,
            `JE-sale${i}`,
            `cod-j-a-o${i}`
          ) &&
          s.storage.sql.exec(
            `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit) VALUES (?, ?, 'cod-j-a-1020', ?, 0), (?, ?, 'cod-j-a-4000', 0, ?)`,
            `sl${i}a`,
            `sale${i}`,
            total,
            `sl${i}b`,
            `sale${i}`,
            total
          )
      );
    expect(await bal(a, 'cod-j-a', '1020')).toBe(0);

    // replay
    const again = val<any>(
      await op(a, 'cod-j-a', 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T1', 'L1', 5000, 100), row('T2', 'L2', 3000, 50), row('T9', 'L9', 700, 20)],
      })
    );
    expect(again.inserted).toBe(0);
    expect(again.journal).toMatchObject({ posted: false, skipped: 'no_new_lines' });
    expect(
      (await sql(a, `SELECT 1 FROM journal_entries WHERE source = 'cod_remittance'`)).length
    ).toBe(1);
    expect(await bal(a, 'cod-j-a', '1030')).toBe(8530);

    // store B untouched by A's import
    expect((await sql(b, `SELECT 1 FROM journal_entries`)).length).toBe(0);
    expect((await sql(b, `SELECT payment_status FROM orders WHERE id = 'cod-j-b-o0'`))[0]).toEqual({
      payment_status: 'unpaid',
    });
    const bOut = val<any>(
      await op(b, 'cod-j-b', 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T1', 'L1', 5000, 100)],
      })
    );
    expect(bOut.journal).toMatchObject({ posted: true, bank: 4900 });
    expect(await bal(a, 'cod-j-a', '1030')).toBe(8530);
    expect(await bal(b, 'cod-j-b', '1030')).toBe(4900);
  });
});

describe('accounting off -> on and the no-sale fallback on workerd (Ruling PAYOUT-COD-5)', () => {
  it('the DO settings write records the off period; a gap-paid order goes to 2170, only an order this import settles credits 1020 unsold', async () => {
    const a = await seed('cod-j-gap', 400);
    const store = 'cod-j-gap';
    // the first statement sets the cutover
    const first = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: [row('T9', 'L9', 100)] })
    );
    expect(first.journal.posted).toBe(true);
    // accounting switched off then on again through the real DO settings write, with NO import in between
    expect(await a.applySettings(store, encodeRpc({ accountingEnabled: false }))).toMatchObject({
      ok: true,
    });
    expect(
      (
        await sql<{ value: number }>(a, `SELECT value FROM do_flags WHERE name = 'cod_ledger_off'`)
      )[0].value
    ).toBe(1);
    expect(await a.applySettings(store, encodeRpc({ accountingEnabled: true }))).toMatchObject({
      ok: true,
    });
    // the gap: order 1 is paid (no sale entry will ever exist)
    await runInDurableObject(a, (_i, s) => {
      s.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = 'cod-j-gap-o1'`);
      s.storage.sql.exec(
        `UPDATE payments SET status = 'completed', paid_at = ? WHERE id = 'cod-j-gap-p1'`,
        Date.now()
      );
    });
    await new Promise(r => setTimeout(r, 20));
    const out = val<any>(
      await op(a, store, 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T1', 'L1', 5000), row('T2', 'L2', 3000)],
      })
    );
    // o0 settled by this import -> 1020 (its sale will post); o1 paid in the gap -> 2170
    expect(out.settled.map((x: any) => x.orderId)).toEqual(['cod-j-gap-o0']);
    expect(out.journal).toMatchObject({ posted: true, applied: 5000, unapplied: 3000 });
    expect(await bal(a, store, '1020')).toBe(-5000);
    expect(await bal(a, store, '2170')).toBe(-3100); // the first statement's unknown parcel (100) + the gap order (3000)
  });
});

describe('a receipt parked on 2170 is applied once the order is paid, on workerd (real StoreDO)', () => {
  // a shipped, unpaid COD order (statement does not pay it before delivery); `total` is the COD due
  async function shipped(store: string, total = 16000) {
    const stub = await seed(store, 900);
    await runInDurableObject(stub, (_i, state) => {
      const x = (q: string, ...p: unknown[]) => state.storage.sql.exec(q, ...p);
      x(
        `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES ('u1', ?, '991', 'shipped', 'unpaid', ?, ?, '{}', '{}')`,
        store,
        total,
        total
      );
      x(
        `INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('pu1', 'u1', 'cod', 'cod_pending', ?)`,
        total
      );
      x(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('shu1', ?, 'u1', 'bosta', 'TU1', 'out_for_delivery', ?, '{}', '{}')`,
        store,
        total
      );
    });
    return stub;
  }
  const statement = (stub: Stub, store: string, gross: number, ref = 'LU1') =>
    op(stub, store, 'importCodRemittances', {
      carrier: 'bosta',
      rows: [row('TU1', ref, gross, 1500)],
    });
  const balances = async (stub: Stub, store: string) => ({
    b1020: await bal(stub, store, '1020'),
    b1030: await bal(stub, store, '1030'),
    b2170: await bal(stub, store, '2170'),
  });
  const unbalanced = (stub: Stub) =>
    sql(
      stub,
      `SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id GROUP BY e.id HAVING SUM(l.debit) <> SUM(l.credit)`
    );
  const applyEntries = async (stub: Stub) =>
    (await sql(stub, `SELECT 1 FROM journal_entries WHERE source_id LIKE 'cod_apply:%'`)).length;
  // the order is paid on delivery exactly like the status op does; the fan-out then posts the sale (journalSale)
  const deliverSql = (stub: Stub) =>
    runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `UPDATE orders SET status = 'delivered', payment_status = 'paid' WHERE id = 'u1'`
      );
      s.storage.sql.exec(
        `UPDATE payments SET status = 'completed', paid_at = ? WHERE id = 'pu1'`,
        Date.now()
      );
    });

  it('statement first, then delivered: 2170 and 1020 clear once; the same event twice and a re-import change nothing', async () => {
    const store = 'cod-apply-1';
    const a = await shipped(store);
    const out = val<any>(await statement(a, store, 16000));
    expect(out.settled).toEqual([]);
    expect(out.journal).toMatchObject({ unapplied: 16000, applied: 0 });
    expect(await balances(a, store)).toEqual({ b1020: 0, b1030: 14500, b2170: -16000 });
    await deliverSql(a);
    const sale = val<any>(await mop(a, store, 'journalSale', { orderId: 'u1' }));
    expect(sale).toMatchObject({ posted: true, codReceiptApplied: 16000 });
    expect(await balances(a, store)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(await applyEntries(a)).toBe(1);
    // same event twice
    expect(val<any>(await mop(a, store, 'journalSale', { orderId: 'u1' })).codReceiptApplied).toBe(
      undefined
    );
    const again = val<any>(await statement(a, store, 16000));
    expect(again).toMatchObject({ inserted: 0, receiptsApplied: [] });
    expect(await balances(a, store)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(await applyEntries(a)).toBe(1);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('delivered first, statement second is unchanged: no apply entry, both accounts clear', async () => {
    const store = 'cod-apply-2';
    const a = await shipped(store);
    await deliverSql(a);
    await runInDurableObject(a, (_i, s) =>
      s.storage.sql.exec(`UPDATE shipments SET status = 'delivered' WHERE id = 'shu1'`)
    );
    await mop(a, store, 'journalSale', { orderId: 'u1' });
    expect(await balances(a, store)).toEqual({ b1020: 16000, b1030: 0, b2170: 0 });
    const out = val<any>(await statement(a, store, 16000));
    expect(out.journal).toMatchObject({ applied: 16000, unapplied: 0 });
    expect(await balances(a, store)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(await applyEntries(a)).toBe(0);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('statement first, then Mark paid: applied once, repeat Mark paid books nothing', async () => {
    const store = 'cod-apply-3';
    const a = await shipped(store);
    await statement(a, store, 16000);
    const first = val<any>(await mop(a, store, 'codMarkPaid', { orderIds: ['u1'] }));
    expect(first.updated).toHaveLength(1);
    expect(val<any>(await mop(a, store, 'journalSale', { orderId: 'u1' }))).toMatchObject({
      codReceiptApplied: 16000,
    });
    expect(val<any>(await mop(a, store, 'codMarkPaid', { orderIds: ['u1'] })).updated).toEqual([]);
    await mop(a, store, 'journalSale', { orderId: 'u1' });
    expect(await balances(a, store)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(await applyEntries(a)).toBe(1);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('a sale posted before the fix: the detector lists it (read-only) and a re-import after delivery applies it', async () => {
    const store = 'cod-apply-4';
    const a = await shipped(store);
    await statement(a, store, 16000);
    await deliverSql(a);
    await runInDurableObject(a, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('sale-u1', ?, 'JE-X', 1, 'order', 'u1', 'posted')`,
        store
      );
      s.storage.sql.exec(
        `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES ('sl-a', 'sale-u1', ?, 16000, 0, 'orders', 'u1'), ('sl-b', 'sale-u1', ?, 0, 16000, 'orders', 'u1')`,
        `${store}-1020`,
        `${store}-4000`
      );
    });
    expect(await balances(a, store)).toEqual({ b1020: 16000, b1030: 14500, b2170: -16000 });
    const lines = async () =>
      (await sql<{ n: number }>(a, `SELECT count(*) AS n FROM journal_lines`))[0].n;
    const before = await lines();
    expect(val<any>(await op(a, store, 'codUnappliedReceipts', {}))).toEqual({
      orders: [{ orderId: 'u1', unapplied: 16000, open: 16000, apply: 16000 }],
      total: 16000,
      truncated: false,
    });
    expect(await lines()).toBe(before);
    const again = val<any>(await statement(a, store, 16000));
    expect(again.receiptsApplied).toEqual([{ orderId: 'u1', amount: 16000 }]);
    expect(await balances(a, store)).toEqual({ b1020: 0, b1030: 14500, b2170: 0 });
    expect(val<any>(await op(a, store, 'codUnappliedReceipts', {})).orders).toEqual([]);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('amount mismatch: lower applies the statement amount; higher clamps at the receivable and the rest stays on 2170', async () => {
    const lowStore = 'cod-apply-low';
    const low = await shipped(lowStore);
    await statement(low, lowStore, 10000);
    await deliverSql(low);
    expect(val<any>(await mop(low, lowStore, 'journalSale', { orderId: 'u1' }))).toMatchObject({
      codReceiptApplied: 10000,
    });
    expect(await balances(low, lowStore)).toMatchObject({ b1020: 6000, b2170: 0 });
    expect(await unbalanced(low)).toEqual([]);

    const highStore = 'cod-apply-high';
    const high = await shipped(highStore);
    await statement(high, highStore, 20000);
    await deliverSql(high);
    expect(val<any>(await mop(high, highStore, 'journalSale', { orderId: 'u1' }))).toMatchObject({
      codReceiptApplied: 16000,
    });
    expect(await balances(high, highStore)).toMatchObject({ b1020: 0, b2170: -4000 });
    await mop(high, highStore, 'journalSale', { orderId: 'u1' });
    expect(await bal(high, highStore, '2170')).toBe(-4000);
    expect(await unbalanced(high)).toEqual([]);
  });

  it('a failing apply never aborts the sale posting or a statement import on workerd (nested transaction stays intact)', async () => {
    const store = 'cod-apply-fail';
    const a = await shipped(store);
    await statement(a, store, 16000);
    await deliverSql(a);
    await runInDurableObject(a, (_i, s) =>
      s.storage.sql.exec(
        `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.source_id LIKE 'cod_apply:%' BEGIN SELECT RAISE(ABORT, 'boom'); END`
      )
    );
    const sale = val<any>(await mop(a, store, 'journalSale', { orderId: 'u1' }));
    expect(sale).toMatchObject({ posted: true, codReceiptApplyError: 'UNKNOWN' });
    expect(await balances(a, store)).toEqual({ b1020: 16000, b1030: 14500, b2170: -16000 });
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('TU1', 'LU1', 16000, 1500), row('T9', 'L9', 700, 0)],
      })
    );
    expect(imp.inserted).toBe(1);
    expect(imp.receiptApplyErrors).toEqual([{ orderId: 'u1', code: 'UNKNOWN' }]);
    expect(await sql(a, `SELECT 1 FROM cod_remittances WHERE line_ref = 'L9'`)).toHaveLength(1);
    await runInDurableObject(a, (_i, s) => s.storage.sql.exec(`DROP TRIGGER boom`));
    expect(val<any>(await mop(a, store, 'journalSale', { orderId: 'u1' }))).toMatchObject({
      codReceiptApplied: 16000,
    });
    expect(await balances(a, store)).toMatchObject({ b1020: 0, b2170: -700 });
    expect(await unbalanced(a)).toEqual([]);
  });
});

describe('migration 0007 on workerd with a ledger that has rows', () => {
  it('rebuilds journal_entries keeping every entry, line, reversal link and bank match; new sources accepted', async () => {
    const stub = stubFor('mig-0007');
    await op(stub, 'mig-0007', 'setProduct', { productId: 'nope', quantity: 0 });
    const m = STORE_MIGRATIONS.find(x => x.id === 'cf-0007_journal_sources')!;
    const out = await runInDurableObject(stub, (_i, state) => {
      const x = (q: string, ...p: unknown[]) => state.storage.sql.exec(q, ...p).toArray();
      x(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a1','mig-0007','1000','c','asset',1),('a2','mig-0007','4000','r','revenue',1)`
      );
      for (let i = 0; i < 400; i++) {
        x(
          `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES (?, 'mig-0007', ?, ?, 'order', ?, 'posted')`,
          `e${i}`,
          `JE-${i}`,
          i,
          `o${i}`
        );
        x(
          `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit) VALUES (?, ?, 'a1', ?, 0), (?, ?, 'a2', 0, ?)`,
          `l${i}a`,
          `e${i}`,
          100 + i,
          `l${i}b`,
          `e${i}`,
          100 + i
        );
      }
      x(`UPDATE journal_entries SET status = 'reversed', reversed_by_id = 'e1' WHERE id = 'e0'`);
      x(
        `INSERT INTO bank_statements (id, store_id, gl_account_id, file_name) VALUES ('bs1','mig-0007','a1','f.csv')`
      );
      x(
        `INSERT INTO bank_transactions (id, statement_id, store_id, date, description, amount_fils, direction, row_hash, matched_journal_entry_id, match_status) VALUES ('bt1','bs1','mig-0007',1,'d',10,'credit','rh','e2','auto_matched')`
      );
      const snap = () => ({
        e: x('SELECT * FROM journal_entries ORDER BY rowid'),
        l: x('SELECT * FROM journal_lines ORDER BY rowid'),
        b: x('SELECT matched_journal_entry_id FROM bank_transactions'),
      });
      const before = JSON.stringify(snap());
      // exactly what the DO runner does: one transaction, statement by statement
      state.storage.transactionSync(() => {
        for (const stmt of splitSql(m.sql)) state.storage.sql.exec(stmt);
      });
      const after = JSON.stringify(snap());
      x(
        `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('c1','mig-0007','JE-c1',1,'cod_remittance','c1','posted')`
      );
      return { same: before === after, fk: x('PRAGMA foreign_key_check').length };
    });
    expect(out).toEqual({ same: true, fk: 0 });
  });

  it('a corrupted copy aborts the migration and rolls it back on workerd: the old table and every row stay', async () => {
    const stub = stubFor('mig-0007-guard');
    await op(stub, 'mig-0007-guard', 'setProduct', { productId: 'nope', quantity: 0 });
    const m = STORE_MIGRATIONS.find(x => x.id === 'cf-0007_journal_sources')!;
    const out = await runInDurableObject(stub, (_i, state) => {
      const x = (q: string, ...p: unknown[]) => state.storage.sql.exec(q, ...p).toArray();
      x(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a1','g','1000','c','asset',1),('a2','g','4000','r','revenue',1)`
      );
      for (let i = 0; i < 20; i++) {
        x(
          `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES (?, 'g', ?, ?, 'order', ?, 'posted')`,
          `e${i}`,
          `JE-${i}`,
          i,
          `o${i}`
        );
        x(
          `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit) VALUES (?, ?, 'a1', ?, 0), (?, ?, 'a2', 0, ?)`,
          `l${i}a`,
          `e${i}`,
          100 + i,
          `l${i}b`,
          `e${i}`,
          100 + i
        );
      }
      const snap = () =>
        JSON.stringify([
          x('SELECT * FROM journal_entries ORDER BY rowid'),
          x('SELECT * FROM journal_lines ORDER BY rowid'),
        ]);
      const before = snap();
      // sabotage: the restore of one line is undone, so the copy no longer matches
      x(
        `CREATE TRIGGER sabotage AFTER INSERT ON journal_lines WHEN NEW.id = 'l3a' BEGIN DELETE FROM journal_lines WHERE id = 'l3a'; END`
      );
      let threw = '';
      try {
        state.storage.transactionSync(() => {
          for (const stmt of splitSql(m.sql)) state.storage.sql.exec(stmt);
        });
      } catch (e) {
        threw = String((e as Error).message);
      }
      x('DROP TRIGGER sabotage');
      const left = x(`SELECT name FROM sqlite_master WHERE name LIKE '%_0007'`).length;
      return { threw, same: before === snap(), left };
    });
    expect(out.threw).toMatch(/_guard_0007|CHECK constraint/);
    expect(out.same).toBe(true);
    expect(out.left).toBe(0);
  });
});
