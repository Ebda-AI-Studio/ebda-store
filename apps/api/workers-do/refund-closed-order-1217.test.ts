import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// PROOF-TESTS-1217 (register rows 3353 and 740). Real StoreDO on workerd, the same money operations the admin refund dialog calls.
//  - 3353: the server (not only the hidden button) refuses a partial refund on a FULLY refunded order, on the doors the tests call:
//    a new return and a money-only refund (an amount); and, once the order status is refunded, an amount and a line refund.
//    NOT covered: a line refund (refundBook with lines only) on an order fully returned but not marked refunded. Main accepts it
//    (no money moves); a separate money PR fixes and tests that.
//  - 740: a «do not restock» unit is NOT put back into inventory value when it is returned through a partial return, nor when the
//    rest of the order is then returned through a second partial return. NOT covered: refunding the WHOLE order afterwards (status
//    refunded): on main that reverses the whole cost entry and restocks the discarded unit; a separate money PR fixes it and adds that test.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const val = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};
const num = (stub: ReturnType<typeof stubFor>, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);

const now = Date.now();
/** A delivered, paid order of 2 tees (10000, cost 4000) + 1 cap (5000, cost 2000), its sale + COGS entries. */
async function seed(store: string) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    x(`INSERT INTO store_config (store_id) VALUES (?)`, store);
    x(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Tee', 'tee', 10000, 3, 'active')`,
      store
    );
    x(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p2', ?, 'Cap', 'cap', 5000, 4, 'active')`,
      store
    );
    x(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
      store
    );
    x(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES ('o1', ?, 'cust', 'ORD-1', 'delivered', 'paid', 25000, 2500, 3150, 0, 25650, 0, '{}', '{}', ?, ?, ?)`,
      store,
      now - 1000,
      now - 1000,
      now - 5000
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 2, 10000, 20000, 4000)`
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i2', 'o1', 'p2', 'Cap', 1, 5000, 5000, 2000)`
    );
    for (const [c, t] of [
      ['1000', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['2150', 'liability'],
      ['2160', 'liability'],
      ['4000', 'revenue'],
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
    const entry = (id: string, src: string, lines: Array<[string, number, number]>) => {
      x(
        `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status, created_at) VALUES (?, ?, ?, ?, 'order', ?, 'posted', ?)`,
        id,
        store,
        `JE-${id}`,
        now,
        src,
        now
      );
      lines.forEach(([a, d, c], i) =>
        x(
          `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          `${id}-${i}`,
          id,
          `a${a}`,
          d,
          c,
          now
        )
      );
    };
    entry('e1', 'o1', [
      ['1000', 25650, 0],
      ['4000', 0, 22500],
      ['2100', 0, 3150],
    ]);
    entry('e2', 'o1:cogs', [
      ['5000', 10000, 0],
      ['1200', 0, 10000],
    ]);
  });
  return stub;
}
const line = (id: string, p: string, name: string, q: number, restock?: boolean) => ({
  orderItemId: id,
  productId: p,
  productName: name,
  quantity: q,
  ...(restock === undefined ? {} : { restock }),
});
const T1 = (q: number, restock?: boolean) => line('i1', 'p1', 'Tee', q, restock);
const C1 = (q: number, restock?: boolean) => line('i2', 'p2', 'Cap', q, restock);

/** The admin "Refund" dialog server side: open (merchant) -> approve -> receive -> claim -> finish -> journal. */
async function partialRefund(stub: ReturnType<typeof stubFor>, store: string, items: object[]) {
  const { returnId } = val<{ returnId: string }>(
    await op(stub, store, 'returnCreate', {
      orderId: 'o1',
      type: 'refund',
      reason: 'damaged in transit',
      byMerchant: true,
      items,
    })
  );
  val(await op(stub, store, 'returnStatus', { returnId, status: 'approved', userId: 'u' }));
  val(await op(stub, store, 'returnStatus', { returnId, status: 'received', userId: 'u' }));
  val(await op(stub, store, 'returnClaim', { returnId, refundMethod: 'cash' }));
  const done = val<{ refundAmount: number }>(
    await op(stub, store, 'returnFinish', { returnId, refundMethod: 'cash', userId: 'u' })
  );
  val(
    await op(stub, store, 'journalPartialReturn', {
      orderId: 'o1',
      refundKey: returnId,
      items: (items as Array<{ orderItemId: string; quantity: number }>).map(i => ({
        orderItemId: i.orderItemId,
        quantity: i.quantity,
      })),
    })
  );
  // the refund's own entry was posted (so "nothing came back to inventory" below is not just "nothing was booked")
  expect(
    await num(
      stub,
      `SELECT count(*) AS n FROM journal_entries WHERE source_id = 'o1:partial:${returnId}'`
    )
  ).toBe(1);
  return { returnId, refundAmount: done.refundAmount };
}
const inventoryGl = (stub: ReturnType<typeof stubFor>) =>
  num(
    stub,
    `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '1200'`
  );

describe('PROOF-TESTS-1217 row 3353: a fully refunded order takes no further partial refund', () => {
  it('a new return and a money-only refund are both refused; nothing moves', async () => {
    const store = 'proof3353';
    const stub = await seed(store);
    const a = await partialRefund(stub, store, [T1(1)]);
    const b = await partialRefund(stub, store, [T1(1), C1(1)]);
    expect(a.refundAmount + b.refundAmount).toBe(25650); // fully refunded: nothing is left to give back
    expect(val(await op(stub, store, 'analyticsRefundQuote', { orderId: 'o1' })).refundable).toBe(
      0
    );

    const refundedBefore = await num(
      stub,
      `SELECT COALESCE(SUM(refunded_amount), 0) AS n FROM payments`
    );
    const entriesBefore = await num(stub, `SELECT count(*) AS n FROM journal_entries`);
    const returnsBefore = await num(stub, `SELECT count(*) AS n FROM returns`);

    const viaReturn = await op(stub, store, 'returnCreate', {
      orderId: 'o1',
      type: 'refund',
      reason: 'again',
      byMerchant: true,
      items: [T1(1)],
    });
    const viaAmount = await op(stub, store, 'refundBook', {
      orderId: 'o1',
      amount: 100,
      refundKey: 'again-amount',
    });
    expect(viaReturn).toMatchObject({ ok: false, code: 'INVALID_QUANTITY' });
    expect(viaAmount).toMatchObject({ ok: false, code: 'REFUND_EXCEEDS_ORDER' });

    // a refusal is an answer, not a write
    expect(await num(stub, `SELECT COALESCE(SUM(refunded_amount), 0) AS n FROM payments`)).toBe(
      refundedBefore
    );
    expect(await num(stub, `SELECT count(*) AS n FROM journal_entries`)).toBe(entriesBefore);
    expect(await num(stub, `SELECT count(*) AS n FROM returns`)).toBe(returnsBefore);
  });
});

describe('PROOF-TESTS-1217 row 3353 (status refunded): a whole-order refund closes the order for partial refunds', () => {
  it('a partial refund (amount or lines) on an order whose status is refunded is refused ORDER_ALREADY_REVERSED', async () => {
    const store = 'proof3353-whole';
    const stub = await seed(store);
    val(await op(stub, store, 'refundBook', { orderId: 'o1' }));
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE status = 'refunded'`)).toBe(1);
    const entries = await num(stub, `SELECT count(*) AS n FROM journal_entries`);
    expect(
      await op(stub, store, 'refundBook', { orderId: 'o1', amount: 100, refundKey: 'late-amount' })
    ).toMatchObject({ ok: false, code: 'ORDER_ALREADY_REVERSED' });
    expect(
      await op(stub, store, 'refundBook', {
        orderId: 'o1',
        lines: [{ orderItemId: 'i1', quantity: 1 }],
        refundKey: 'late-lines',
      })
    ).toMatchObject({ ok: false, code: 'ORDER_ALREADY_REVERSED' });
    expect(await num(stub, `SELECT count(*) AS n FROM journal_entries`)).toBe(entries);
  });
});

describe('PROOF-TESTS-1217 row 740: a «do not restock» unit returned through partial returns never returns to inventory value', () => {
  it('the partial return of a not-restocked cap leaves its cost expensed, the stock untouched', async () => {
    const store = 'proof740-partial';
    const stub = await seed(store);
    const before = await inventoryGl(stub); // 1200 after the sale: -10000 (the COGS credit)
    const r = await partialRefund(stub, store, [C1(1, false)]);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p2'`)).toBe(4);
    expect(await inventoryGl(stub)).toBe(before); // not a piaster of the cap's 2000 came back
    expect(
      await num(
        stub,
        `SELECT COUNT(*) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
          WHERE e.source_id = 'o1:partial:${r.returnId}:cogs' AND l.account_id = 'a1200' AND l.debit > 0`
      )
    ).toBe(0);
    expect(await num(stub, `SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`)).toBe(0);
  });

  it('then the rest is returned through a second partial return: only the units that went back on the shelf return to inventory value', async () => {
    const store = 'proof740-full';
    const stub = await seed(store);
    await partialRefund(stub, store, [C1(1, false)]); // the cap is returned and thrown away
    const mid = await inventoryGl(stub);
    // the two tees are the rest of the order: refund them, restocked
    await partialRefund(stub, store, [T1(2, true)]);
    // inventory value: the sale took 10000 out; only the two tees (2 x 4000) came back, never the cap's 2000
    expect(await inventoryGl(stub)).toBe(mid + 8000);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`)).toBe(5);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p2'`)).toBe(4);
    expect(await num(stub, `SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`)).toBe(0);
  });
});
