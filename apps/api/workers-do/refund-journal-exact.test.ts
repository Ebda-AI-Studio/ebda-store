import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { runMigrations } from '../src/cf/store-do/migrations';

// Live defect (money, P1): a COD order of 16000 = items 10000 + shipping 6000, refunded by line, journaled the WHOLE sale.
// On real workerd + the real StoreDO: every refund path (line return, amount-only provider refund, whole-order event) books
// exactly its own amount once, in any delivery order and on redelivery; the sum of reversals never exceeds the sale; every
// entry balances. Each refund path is driven through the same money operations the refund routes call (CF-RETURNS-1).
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Stub = ReturnType<typeof stubFor>;
const op = async (stub: Stub, store: string, name: string, args: object, key?: string) =>
  (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
const val = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};
const one = (stub: Stub, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);
const now = Date.now();

/** Delivered COD order: 2 tees at 5000 (10000) + 6000 shipping = 16000, paid, with its sale + COGS entries posted. */
async function seed(store: string, oid = 'o1') {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, store);
    x(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Tee', 'tee', 5000, 3, 'active', 2000)`,
      store
    );
    x(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
      store
    );
    x(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES (?, ?, 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, 0, 6000, 16000, 0, '{}', '{}', ?, ?, ?)`,
      oid,
      store,
      now - 1000,
      now - 1000,
      now - 5000
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', ?, 'p1', 'Tee', 2, 5000, 10000, 2000)`,
      oid
    );
    x(
      `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', ?, 'cod', 'completed', 16000, ?, ?)`,
      oid,
      now,
      now
    );
    for (const [c, t] of [
      ['1020', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['2150', 'liability'],
      ['4000', 'revenue'],
      ['4010', 'revenue'],
      ['4090', 'revenue'],
      ['5000', 'expense'],
    ])
      x(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
        c,
        store,
        c,
        c,
        t
      );
  });
  expect(val(await op(stub, store, 'journalSale', { orderId: oid })).posted).toBe(true);
  return stub;
}

/** A completed cash return of `qty` units of the tee (what a refund by line records). */
async function returnLine(stub: Stub, store: string, qty: number, oid = 'o1'): Promise<string> {
  const returnId = val(
    await op(stub, store, 'returnCreate', {
      orderId: oid,
      customerId: 'cust',
      type: 'return',
      reason: 'wrong size',
      items: [{ orderItemId: 'i1', productId: 'p1', productName: 'Tee', quantity: qty }],
    })
  ).returnId as string;
  val(await op(stub, store, 'returnStatus', { returnId, status: 'approved', userId: 'u1' }));
  val(await op(stub, store, 'returnStatus', { returnId, status: 'received', userId: 'u1' }));
  val(await op(stub, store, 'returnClaim', { returnId, refundMethod: 'cash' }));
  val(await op(stub, store, 'returnFinish', { returnId, refundMethod: 'cash', userId: 'u1' }));
  return returnId;
}

const refundDebits = (stub: Stub) =>
  one(
    stub,
    `SELECT COALESCE(SUM(l.debit), 0) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.source_id LIKE 'o1:partial:%' AND e.source_id NOT LIKE '%:cogs' AND e.status = 'posted'`
  );
const net = (stub: Stub, code: string) =>
  one(
    stub,
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '${code}'`
  );
const balanced = async (stub: Stub) =>
  expect(await one(stub, `SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`)).toBe(0);

describe('refund journal books exactly the refunded amount (workerd + DO)', () => {
  it('partial by line: one of two units books Dr sales 5000, Cr Cash COD 5000; sale and shipping stand', async () => {
    const store = 'rj-line';
    const stub = await seed(store);
    const returnId = await returnLine(stub, store, 1);
    val(
      await op(stub, store, 'journalPartialReturn', {
        orderId: 'o1',
        refundKey: returnId,
        items: [{ orderItemId: 'i1', quantity: 1 }],
      })
    );
    expect(await refundDebits(stub)).toBe(5000);
    expect(await net(stub, '4010')).toBe(6000);
    expect(await net(stub, '4000')).toBe(5000);
    await balanced(stub);
  });

  it('the live scenario: every line returned (shipping kept) books 10000 only, twice delivered posts once; the 6000 later never exceeds the sale', async () => {
    const store = 'rj-live';
    const stub = await seed(store);
    await returnLine(stub, store, 2);
    for (let i = 0; i < 3; i++) val(await op(stub, store, 'journalRefund', { orderId: 'o1' }));
    expect(await refundDebits(stub)).toBe(10000);
    expect(await net(stub, '4010')).toBe(6000);
    expect(await net(stub, '4000')).toBe(0);
    expect(await net(stub, '1020')).toBe(-6000);
    expect(
      await one(stub, `SELECT status = 'posted' AS n FROM journal_entries WHERE source_id = 'o1'`)
    ).toBe(1);
    val(
      await op(stub, store, 'journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:ship',
        amount: 6000,
      })
    );
    expect(await refundDebits(stub)).toBe(16000);
    // a refund over what remains is clamped to 0, recorded as an alert, never refused
    const over = val(
      await op(stub, store, 'journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:over',
        amount: 500,
      })
    );
    expect(over.skipped).toBe('clamped');
    expect(over.moneyAlerts[0].kind).toBe('refund_journal_clamped');
    expect(await refundDebits(stub)).toBe(16000);
    await balanced(stub);
  });

  it('out of order and twice: line return + 3000 provider refund book 13000 whichever event runs first', async () => {
    for (const order of ['return-first', 'amount-first']) {
      const store = `rj-order-${order}`;
      const stub = await seed(store);
      await returnLine(stub, store, 2);
      const whole = async () => val(await op(stub, store, 'journalRefund', { orderId: 'o1' }));
      const amount = async () =>
        val(
          await op(stub, store, 'journalAmountOnlyRefund', {
            orderId: 'o1',
            refundKey: 'refund:p1',
            amount: 3000,
          })
        );
      if (order === 'return-first') {
        await whole();
        await amount();
      } else {
        await amount();
        await whole();
      }
      await whole();
      await amount();
      expect(await refundDebits(stub)).toBe(13000);
      expect(await net(stub, '4010')).toBe(6000);
      await balanced(stub);
    }
  });

  it('two partials that sum to the total, in either order with the whole-order event: items 10000 only, never above the sale', async () => {
    for (const order of ['partials-first', 'whole-between']) {
      const store = `rj-two-${order}`;
      const stub = await seed(store);
      const r1 = await returnLine(stub, store, 1);
      const r2 = await returnLine(stub, store, 1);
      const partial = async (id: string) =>
        val(
          await op(stub, store, 'journalPartialReturn', {
            orderId: 'o1',
            refundKey: id,
            items: [{ orderItemId: 'i1', quantity: 1 }],
          })
        );
      if (order === 'partials-first') {
        await partial(r1);
        await partial(r2);
      } else {
        await partial(r1);
        val(await op(stub, store, 'journalRefund', { orderId: 'o1' }));
        await partial(r2);
      }
      val(await op(stub, store, 'journalRefund', { orderId: 'o1' }));
      expect(await refundDebits(stub)).toBe(10000);
      expect(await refundDebits(stub)).toBeLessThanOrEqual(16000);
      expect(await net(stub, '4010')).toBe(6000);
      await balanced(stub);
    }
  });

  // Live defect (P1): the COGS lookup used `LIKE '<orderId>:partial:%:cogs'`, 51 bytes for a uuid order id; workerd rejects a
  // LIKE pattern over 50 bytes, the throw rolled the whole transaction back and the refund booked nothing. Short test ids
  // ('o1') never reached the limit, so this case uses real uuids.
  it('real 36-char uuid order id: every line returned (shipping kept) books 12000 refund plus the COGS reversal, once', async () => {
    const store = 'rj-uuid';
    const oid = crypto.randomUUID();
    const stub = await seed(store, oid);
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(`UPDATE orders SET total = 18000, shipping = 8000 WHERE id = ?`, oid);
      s.storage.sql.exec(`UPDATE payments SET amount = 18000 WHERE order_id = ?`, oid);
    });
    // seed() booked the sale at 16000; re-book it at the 18000 order total
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(`DELETE FROM journal_lines`);
      s.storage.sql.exec(`DELETE FROM journal_entries`);
    });
    val(await op(stub, store, 'journalSale', { orderId: oid }));
    // return all lines, refund 12000 of 18000 (shipping kept): the returns row carries the refunded amount
    const returnId = await returnLine(stub, store, 2, oid);
    await runInDurableObject(stub, (_i, s) =>
      s.storage.sql.exec(`UPDATE returns SET refund_amount = 12000 WHERE id = ?`, returnId)
    );
    expect(oid).toHaveLength(36);
    const call = async () => val(await op(stub, store, 'journalRefund', { orderId: oid }));
    await call();
    const entries = (suffix: string) =>
      runInDurableObject(
        stub,
        (_i, s) =>
          s.storage.sql
            .exec(
              `SELECT id FROM journal_entries WHERE source_id = ?`,
              `${oid}:partial:${returnId}${suffix}`
            )
            .toArray().length
      );
    expect(await entries('')).toBe(1);
    const refund = await runInDurableObject(stub, (_i, s) =>
      s.storage.sql
        .exec(
          `SELECT a.code AS code, l.debit AS debit, l.credit AS credit FROM journal_lines l
             JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
            WHERE e.source_id = ? ORDER BY l.debit DESC`,
          `${oid}:partial:${returnId}`
        )
        .toArray()
    );
    expect(refund.reduce((t, r) => t + Number(r.debit), 0)).toBe(12000);
    expect(refund.find(r => Number(r.credit) === 12000)?.code).toBe('1020');
    // split by what the sale booked: 10000 items + 2000 of the 8000 shipping
    expect(refund.filter(r => Number(r.debit) > 0).map(r => [r.code, Number(r.debit)])).toEqual([
      ['4000', 10000],
      ['4010', 2000],
    ]);
    const cogs = await one(
      stub,
      `SELECT COUNT(*) AS n FROM journal_entries WHERE source_id = '${oid}:partial:settle:cogs'`
    );
    expect(cogs).toBe(1);
    const total = () => one(stub, `SELECT COUNT(*) AS n FROM journal_entries`);
    const before = await total();
    await call();
    expect(await total()).toBe(before);
    await balanced(stub);
  });

  it('root cause on workerd: a 51-byte LIKE pattern (uuid + ":partial:%:cogs") is refused', async () => {
    const stub = stubFor('rj-like-limit');
    const run = (len: number) =>
      runInDurableObject(
        stub,
        (_i, st) => st.storage.sql.exec(`SELECT 'x' LIKE ? AS n`, 'a'.repeat(len)).one().n
      );
    expect(await run(50)).toBe(0);
    await expect(run(36 + ':partial:%:cogs'.length)).rejects.toThrow(/pattern too complex/);
  });

  // Same limit, second site (loyalty.ts partialRevoked): `LIKE 'refund-revoke:<earnTxId>:p:%'` was 54 bytes for a uuid earn id and
  // ran on the second refund of an order that earned points (a partial revoke row exists), so the refund op threw instead of taking the points back.
  it('real uuid ids: a refund takes back the points the order earned (no 50-byte LIKE failure)', async () => {
    const store = 'rj-loyalty';
    const oid = crypto.randomUUID();
    const stub = await seed(store, oid);
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `UPDATE store_config SET loyalty_enabled = 1, loyalty_settings = ? WHERE store_id = ?`,
        JSON.stringify({
          pointsPerEgp: 1,
          expirationMonths: 12,
          minRedeemPoints: 1,
          maxRedeemPercent: 100,
        }),
        store
      );
      s.storage.sql.exec(
        `INSERT OR IGNORE INTO customers (id, store_id, first_name, last_name) VALUES ('cust', ?, 'A', 'B')`,
        store
      );
    });
    const earned = val(
      await op(stub, store, 'loyaltyEarn', {
        customerId: 'cust',
        orderId: oid,
        featureEnabled: true,
      })
    );
    expect(earned.pointsEarned).toBeGreaterThan(0);
    // a first partial refund already took 10 points (the LIKE only runs when an adjust row exists for the order)
    await runInDurableObject(stub, (_i, s) => {
      const earn = s.storage.sql
        .exec(
          `SELECT id FROM loyalty_transactions WHERE order_id = ? AND type = 'earn_purchase'`,
          oid
        )
        .one().id as string;
      s.storage.sql.exec(
        `INSERT INTO loyalty_transactions (id, store_id, customer_id, order_id, type, points, description, created_at)
         VALUES (?, ?, 'cust', ?, 'adjust', -10, ?, ?)`,
        crypto.randomUUID(),
        store,
        oid,
        `refund-revoke:${earn}:p:ret-1`,
        now
      );
      s.storage.sql.exec(
        `UPDATE loyalty_points SET points = points - 10 WHERE customer_id = 'cust'`
      );
    });
    const rev = val(await op(stub, store, 'loyaltyReverseEarned', { orderId: oid }));
    expect(rev.pointsReversed).toBe(earned.pointsEarned - 10);
    expect(
      await one(stub, `SELECT points AS n FROM loyalty_points WHERE customer_id = 'cust'`)
    ).toBe(0);
  });
});
