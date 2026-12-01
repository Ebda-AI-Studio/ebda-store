import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import { applyUnappliedCodReceipts, reverseEntry } from '../../../packages/repo/src/do/ledger';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Plan 2026-12-01-cod-reclass-undo-import (Ruling PAYOUT-UNDO-1) on REAL workerd (StoreDO SQLite): undoing a courier statement
// import reverses its entry and the receipt applications that depend on it, frees the lines so the same statement can be
// imported again (once), un-matches bank lines, never touches another store; and the nightly sweep applies receipts still
// parked on 2170 exactly once, clamping what an order cannot absorb.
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

/** two delivered, unpaid COD orders (5000 / 3000) with bosta shipments T1 / T2 */
async function seed(store: string, orderBase: number) {
  const stub = stubFor(store);
  await op(stub, store, 'setProduct', { productId: 'nope', quantity: 0 });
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
const count = async (stub: Stub, where: string) =>
  (await sql<{ n: number }>(stub, `SELECT COUNT(*) AS n FROM journal_entries WHERE ${where}`))[0].n;
const unbalanced = (stub: Stub) =>
  sql(
    stub,
    `SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id GROUP BY e.id HAVING SUM(l.debit) <> SUM(l.credit)`
  );
/** what the order/created fan-out posts in production: the sale debit on 1020 */
const postSale = (stub: Stub, store: string, i: number, total: number) =>
  runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES (?, ?, ?, 1, 'order', ?, 'posted')`,
      `${store}-sale${i}`,
      store,
      `JE-${store}-sale${i}`,
      `${store}-o${i}`
    );
    s.storage.sql.exec(
      `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES (?, ?, ?, ?, 0, 'orders', ?), (?, ?, ?, 0, ?, 'orders', ?)`,
      `${store}-sl${i}a`,
      `${store}-sale${i}`,
      `${store}-1020`,
      total,
      `${store}-o${i}`,
      `${store}-sl${i}b`,
      `${store}-sale${i}`,
      `${store}-4000`,
      total,
      `${store}-o${i}`
    );
  });

const IMPORT = [row('T1', 'L1', 5000, 100), row('T2', 'L2', 3000, 50)];
const undo = (stub: Stub, store: string, entryId: string, reason = 'wrong carrier file') =>
  op(stub, store, 'undoCodImport', { entryId, reason, userId: 'u-admin' });

describe('undo a courier statement import on workerd', () => {
  it('reverses the batch entry, frees the lines, a re-import posts exactly once, a second undo changes nothing', async () => {
    const store = 'cod-undo-1';
    const a = await seed(store, 100);
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    expect(imp.settled).toHaveLength(2);
    await postSale(a, store, 0, 5000);
    await postSale(a, store, 1, 3000);
    expect(await bal(a, store, '1020')).toBe(0);
    expect(await bal(a, store, '1030')).toBe(7850);

    const r = val<any>(await undo(a, store, imp.journal.entryId));
    expect(r).toMatchObject({
      alreadyUndone: false,
      reversedEntries: 1,
      linesFreed: 2,
      bankLinesUnmatched: 0,
    });
    expect(r.ordersStillPaid.sort()).toEqual([`${store}-o0`, `${store}-o1`]);
    // the books are exactly as before the import: the receivable is open again, no cash, no fee
    expect(await bal(a, store, '1030')).toBe(0);
    expect(await bal(a, store, '5700')).toBe(0);
    expect(await bal(a, store, '1020')).toBe(8000);
    expect(await unbalanced(a)).toEqual([]);
    const rows = await sql<{ source: string; line_ref: string }>(
      a,
      `SELECT source, line_ref FROM cod_remittances ORDER BY line_ref`
    );
    expect(rows).toHaveLength(2);
    expect(rows.every(x => x.source.endsWith(':undone') && x.line_ref.includes('~undone~'))).toBe(
      true
    );

    // replaying the undo is a no-op
    const again = val<any>(await undo(a, store, imp.journal.entryId));
    expect(again).toMatchObject({ alreadyUndone: true, reversedEntries: 0, linesFreed: 0 });
    expect(await count(a, `source = 'cod_remittance'`)).toBe(2); // batch + its reversal

    // the same statement imported again books ONCE; a third import is all duplicates
    const re = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    expect(re.inserted).toBe(2);
    expect(re.journal).toMatchObject({ posted: true, bank: 7850, fees: 150, applied: 8000 });
    expect(await bal(a, store, '1030')).toBe(7850);
    expect(await bal(a, store, '1020')).toBe(0);
    const third = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    expect(third).toMatchObject({ inserted: 0 });
    expect(third.journal).toMatchObject({ posted: false, skipped: 'no_new_lines' });
    expect(
      await count(
        a,
        `source = 'cod_remittance' AND source_id LIKE 'cod_import:%' AND source_id NOT LIKE '%:reversal' AND status = 'posted'`
      )
    ).toBe(1);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('undone lines are not counted as collected cash or as duplicates when the statement comes again', async () => {
    const store = 'cod-undo-2';
    const a = await seed(store, 200);
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: [IMPORT[0]] })
    );
    await undo(a, store, imp.journal.entryId);
    // a different reference for the same parcel would be a "suspected duplicate" of a LIVE line; of an undone one it is not
    const re = val<any>(
      await op(a, store, 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T1', 'L1-new', 5000, 100)],
      })
    );
    expect(re.heldDuplicates).toEqual([]);
    expect(re.journal).toMatchObject({ posted: true });
  });

  it('also reverses the receipt application that cleared a line of the import (2170 / 1020 return to the pre-import state)', async () => {
    const store = 'cod-undo-3';
    const a = await seed(store, 300);
    // statement first (parked on 2170), then the order is paid and the sale posts -> cod_apply
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T9', 'L9', 4000)],
      })
    );
    expect(await bal(a, store, '2170')).toBe(-4000);
    // pretend T9 is order o0's parcel: point the line at its shipment, pay the order, post the sale through the real op
    await runInDurableObject(a, (_i, s) => {
      s.storage.sql.exec(`UPDATE cod_remittances SET shipment_id = ?`, `${store}-sh0`);
      s.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, `${store}-o0`);
      s.storage.sql.exec(
        `UPDATE payments SET status = 'completed', paid_at = ? WHERE id = ?`,
        Date.now(),
        `${store}-p0`
      );
    });
    expect(
      val<any>(await mop(a, store, 'journalSale', { orderId: `${store}-o0` })).codReceiptApplied
    ).toBe(4000);
    expect(await count(a, `source_id LIKE 'cod_apply:%'`)).toBe(1);
    expect(await bal(a, store, '2170')).toBe(0);

    const r = val<any>(await undo(a, store, imp.journal.entryId));
    expect(r.reversedEntries).toBe(2); // the apply + the batch
    expect(await bal(a, store, '2170')).toBe(0);
    expect(await bal(a, store, '1030')).toBe(0);
    expect(await bal(a, store, '1020')).toBe(5000); // the sale debit only: the receivable is open again
    // the nightly sweep must NOT resurrect the undone line
    expect(val<any>(await op(a, store, 'sweepCodUnappliedReceipts', {})).applied).toBe(0);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('un-matches the bank line that was matched to the reversed entry', async () => {
    const store = 'cod-undo-4';
    const a = await seed(store, 400);
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    await runInDurableObject(a, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO bank_statements (id, store_id, gl_account_id, file_name) VALUES ('bs1', ?, ?, 'f.csv')`,
        store,
        `${store}-1030`
      );
      s.storage.sql.exec(
        `INSERT INTO bank_transactions (id, statement_id, store_id, date, description, amount_fils, direction, row_hash, matched_journal_entry_id, match_status, confidence)
         VALUES ('bt1', 'bs1', ?, 1, 'bosta', 7850, 'credit', 'h1', ?, 'auto_matched', 90)`,
        store,
        imp.journal.entryId
      );
    });
    expect(val<any>(await undo(a, store, imp.journal.entryId)).bankLinesUnmatched).toBe(1);
    expect(
      (
        await sql(
          a,
          `SELECT matched_journal_entry_id AS m, match_status AS s FROM bank_transactions WHERE id = 'bt1'`
        )
      )[0]
    ).toEqual({ m: null, s: 'unmatched' });
  });

  it('refuses anything that is not a courier import, needs a reason, and never reaches another store', async () => {
    const store = 'cod-undo-5';
    const other = 'cod-undo-5b';
    const a = await seed(store, 500);
    const b = await seed(other, 600);
    const impA = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    await postSale(a, store, 0, 5000);
    // a sale entry is not an import
    const bad = await undo(a, store, `${store}-sale0`);
    expect(bad).toMatchObject({ ok: false, code: 'NOT_A_COD_IMPORT' });
    expect(await undo(a, store, impA.journal.entryId, 'x')).toMatchObject({
      ok: false,
      code: 'BAD_ARGS',
    });
    expect(await undo(a, store, 'no-such-entry')).toMatchObject({
      ok: false,
      code: 'JOURNAL_NOT_FOUND',
    });
    // store B cannot undo store A's import (tenant scope), and A is unchanged
    const cross = await undo(b, other, impA.journal.entryId);
    expect(cross).toMatchObject({ ok: false, code: 'JOURNAL_NOT_FOUND' });
    expect(await bal(a, store, '1030')).toBe(7850);
    expect(
      (await sql(a, `SELECT 1 FROM cod_remittances WHERE source LIKE '%:undone'`)).length
    ).toBe(0);
    // a row of ANOTHER store inside this DO's storage (a mis-routed write) is out of reach too: the query is store-scoped itself
    await runInDurableObject(a, (_i, s) =>
      s.storage.sql.exec(
        `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES ('foreign-1', 'someone-else', 'JE-F1', 1, 'cod_remittance', 'cod_import:foreign', 'posted')`
      )
    );
    expect(await undo(a, store, 'foreign-1')).toMatchObject({
      ok: false,
      code: 'JOURNAL_NOT_FOUND',
    });
    expect((await sql(a, `SELECT status FROM journal_entries WHERE id = 'foreign-1'`))[0]).toEqual({
      status: 'posted',
    });
    // B's own import is undone without touching A
    const impB = val<any>(
      await op(b, other, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    val<any>(await undo(b, other, impB.journal.entryId));
    expect(await bal(b, other, '1030')).toBe(0);
    expect(await bal(a, store, '1030')).toBe(7850);
  });

  it('a re-import into a closed month posts on the first open instant: the closed month never changes', async () => {
    const store = 'cod-undo-6';
    const a = await seed(store, 700);
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    await undo(a, store, imp.journal.entryId);
    const lock = Date.parse('2026-11-01T00:00:00Z');
    await runInDurableObject(a, (_i, s) =>
      s.storage.sql.exec(
        `UPDATE store_config SET settings = ? WHERE store_id = ?`,
        JSON.stringify({ accountingLock: { through: '2026-10-31', untilMs: lock } }),
        store
      )
    );
    const re = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    expect(re.journal.posted).toBe(true);
    const at = (
      await sql<{ posted_at: number }>(
        a,
        `SELECT posted_at FROM journal_entries WHERE id = ?`,
        re.journal.entryId
      )
    )[0].posted_at;
    expect(at).toBe(lock);
    expect(await bal(a, store, '1030')).toBe(7850);
  });
});

describe('nightly sweep of receipts parked on 2170 (workerd)', () => {
  async function parked(store: string, gross: number) {
    const a = await seed(store, 800);
    // not delivered yet, so the statement cannot pay it (S3-O7 needs a delivered parcel)
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec(
        `UPDATE shipments SET status = 'out_for_delivery' WHERE id = ?`,
        `${store}-sh0`
      );
      st.storage.sql.exec(`UPDATE orders SET status = 'shipped' WHERE id = ?`, `${store}-o0`);
    });
    // the statement lands before the order is paid: parked on 2170
    await op(a, store, 'importCodRemittances', {
      carrier: 'bosta',
      rows: [row('T1', 'LP', gross)],
    });
    // later the order is paid and its sale posts WITHOUT the apply hook (data from before the fix / a failed apply)
    await runInDurableObject(a, (_i, s) => {
      s.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, `${store}-o0`);
      s.storage.sql.exec(
        `UPDATE payments SET status = 'completed', paid_at = ? WHERE id = ?`,
        Date.now(),
        `${store}-p0`
      );
    });
    await postSale(a, store, 0, 5000);
    return a;
  }

  it('applies once: the second run finds nothing, the books balance', async () => {
    const store = 'cod-sweep-1';
    const a = await parked(store, 5000);
    expect(await bal(a, store, '2170')).toBe(-5000);
    const first = val<any>(await op(a, store, 'sweepCodUnappliedReceipts', {}));
    expect(first).toMatchObject({ applied: 5000, orders: 1, failed: [], parked: 0 });
    expect(await bal(a, store, '2170')).toBe(0);
    expect(await bal(a, store, '1020')).toBe(0);
    const second = val<any>(await op(a, store, 'sweepCodUnappliedReceipts', {}));
    expect(second).toMatchObject({ applied: 0, orders: 0 });
    expect(await count(a, `source_id LIKE 'cod_apply:%'`)).toBe(1);
    expect(await unbalanced(a)).toEqual([]);
  });

  it('clamps to the open 1020 balance, keeps the rest parked and reports it once per change', async () => {
    const store = 'cod-sweep-2';
    const a = await parked(store, 7000); // the courier remitted 7000 for a 5000 order
    const first = val<any>(await op(a, store, 'sweepCodUnappliedReceipts', {}));
    expect(first).toMatchObject({ applied: 5000, parked: 2000, parkedChanged: true });
    expect(await bal(a, store, '1020')).toBe(0);
    expect(await bal(a, store, '2170')).toBe(-2000);
    const second = val<any>(await op(a, store, 'sweepCodUnappliedReceipts', {}));
    expect(second).toMatchObject({ applied: 0, parked: 2000, parkedChanged: false });
    expect(await count(a, `source_id LIKE 'cod_apply:%'`)).toBe(1);
  });

  it('accounting off posts nothing; another store is never swept', async () => {
    const store = 'cod-sweep-3';
    const a = await parked(store, 5000);
    const b = await parked('cod-sweep-3b', 5000);
    await runInDurableObject(a, (_i, s) =>
      s.storage.sql.exec(`UPDATE store_config SET accounting_enabled = 0 WHERE store_id = ?`, store)
    );
    expect(val<any>(await op(a, store, 'sweepCodUnappliedReceipts', {})).applied).toBe(0);
    expect(await count(a, `source_id LIKE 'cod_apply:%'`)).toBe(0);
    // B's sweep applies B only
    expect(val<any>(await op(b, 'cod-sweep-3b', 'sweepCodUnappliedReceipts', {})).applied).toBe(
      5000
    );
    expect(await bal(a, store, '2170')).toBe(-5000);
  });
});

// Inner guards on the real StoreDO (rule 24): the layers behind the undo and the sweep, called with a foreign scope / accounting off.
describe('inner guards on workerd (rule 17, rule 19, rule 24)', () => {
  it('reverseEntry of store A called with store B scope is refused, and A stays posted', async () => {
    const store = 'cod-inner-1';
    const a = await seed(store, 1000);
    const imp = val<any>(
      await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: IMPORT })
    );
    const outcome = await runInDurableObject(a, (_i, state) => {
      const db = doSyncSql(state.storage);
      try {
        reverseEntry(db, { storeId: 'someone-else', entryId: imp.journal.entryId });
        return 'reversed';
      } catch (e) {
        return (e as { code?: string }).code ?? 'threw';
      }
    });
    expect(outcome).toBe('JOURNAL_NOT_FOUND');
    expect(
      (await sql(a, `SELECT status FROM journal_entries WHERE id = ?`, imp.journal.entryId))[0]
    ).toEqual({ status: 'posted' });
    expect(await count(a, `source_id LIKE '%:reversal'`)).toBe(0);
    expect(await bal(a, store, '1030')).toBe(7850);
  });

  it('applyUnappliedCodReceipts posts nothing with accounting off, and applies exactly once with it on', async () => {
    const store = 'cod-inner-2';
    const a = await seed(store, 1100);
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec(
        `UPDATE shipments SET status = 'out_for_delivery' WHERE id = ?`,
        `${store}-sh0`
      );
      st.storage.sql.exec(`UPDATE orders SET status = 'shipped' WHERE id = ?`, `${store}-o0`);
    });
    await op(a, store, 'importCodRemittances', { carrier: 'bosta', rows: [row('T1', 'LI', 5000)] });
    await runInDurableObject(a, (_i, st) => {
      st.storage.sql.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = ?`, `${store}-o0`);
      st.storage.sql.exec(
        `UPDATE payments SET status = 'completed', paid_at = ? WHERE id = ?`,
        Date.now(),
        `${store}-p0`
      );
    });
    await postSale(a, store, 0, 5000);
    expect(await bal(a, store, '2170')).toBe(-5000);
    const apply = () =>
      runInDurableObject(a, (_i, state) =>
        applyUnappliedCodReceipts(doSyncSql(state.storage), {
          storeId: store,
          orderId: `${store}-o0`,
        })
      );
    await runInDurableObject(a, (_i, st) =>
      st.storage.sql.exec(
        `UPDATE store_config SET accounting_enabled = 0 WHERE store_id = ?`,
        store
      )
    );
    expect(await apply()).toEqual({ applied: 0 });
    expect(await count(a, `source_id LIKE 'cod_apply:%'`)).toBe(0);
    expect(await bal(a, store, '2170')).toBe(-5000);
    await runInDurableObject(a, (_i, st) =>
      st.storage.sql.exec(
        `UPDATE store_config SET accounting_enabled = 1 WHERE store_id = ?`,
        store
      )
    );
    expect((await apply()).applied).toBe(5000);
    expect((await apply()).applied).toBe(0);
    expect(await count(a, `source_id LIKE 'cod_apply:%'`)).toBe(1);
    expect(await bal(a, store, '2170')).toBe(0);
  });
});
