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
async function seed(store: string) {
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
       VALUES ('o1', ?, 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, 0, 6000, 16000, 0, '{}', '{}', ?, ?, ?)`,
      store,
      now - 1000,
      now - 1000,
      now - 5000
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 2, 5000, 10000, 2000)`
    );
    x(
      `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', 'cod', 'completed', 16000, ?, ?)`,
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
  expect(val(await op(stub, store, 'journalSale', { orderId: 'o1' })).posted).toBe(true);
  return stub;
}

/** A completed cash return of `qty` units of the tee (what a refund by line records). */
async function returnLine(stub: Stub, store: string, qty: number): Promise<string> {
  const returnId = val(
    await op(stub, store, 'returnCreate', {
      orderId: 'o1',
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
});
