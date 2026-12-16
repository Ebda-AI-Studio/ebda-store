import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// COD-FEE-INCOME-ACCOUNT-1216 (money, P1): a paid COD order whose total carries a cash-on-delivery fee got NO sale journal,
// because the sale credited goods, VAT and delivery but not the fee, so DR exceeded CR (JOURNAL_UNBALANCED).
// On real workerd + the real StoreDO: goods 10000 + delivery 6000 + COD fee 2000 = 18000 books one balanced entry with the fee
// on 4020 (created on the spot for a chart seeded before it existed), a refund reverses it, and an order the sweep never
// journaled (paid long ago) is journaled by the same sale op the backfill uses, and by the repair sweep inside its window.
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
const DAY = 86_400_000;

/**
 * A paid COD order, journal NOT yet posted. The chart is the OLD one (no 4020), as every store seeded before this change has.
 * `tax` is added on top (exclusive VAT on goods + delivery + fee); `paidAt` is when the courier collected it.
 */
async function seed(
  store: string,
  o: { tax?: number; paidAt?: number; oid?: string; number?: string } = {}
) {
  const oid = o.oid ?? 'o1';
  const tax = o.tax ?? 0;
  const paidAt = o.paidAt ?? now - 1000;
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    if (oid === 'o1') {
      x(`INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, store);
      x(
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Tee', 'tee', 5000, 3, 'active')`,
        store
      );
      x(
        `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
        store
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
    }
    x(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, cod_fee, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES (?, ?, 'cust', ?, 'delivered', 'paid', 10000, 0, ?, 6000, 2000, ?, 0, '{}', '{}', ?, ?, ?)`,
      oid,
      store,
      o.number ?? `ORD-${oid}`,
      tax,
      18000 + tax,
      paidAt,
      paidAt,
      paidAt - 5000
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES ('i-' || ?, ?, 'p1', 'Tee', 2, 5000, 10000)`,
      oid,
      oid
    );
    x(
      `INSERT INTO payments (id, order_id, provider, status, amount, paid_at, created_at, updated_at) VALUES ('pay-' || ?, ?, 'cod', 'completed', ?, ?, ?, ?)`,
      oid,
      oid,
      18000 + tax,
      paidAt,
      paidAt,
      paidAt
    );
  });
  return stub;
}

const credit = (stub: Stub, code: string) =>
  one(
    stub,
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '${code}'`
  );
const balanced = async (stub: Stub) =>
  expect(await one(stub, `SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`)).toBe(0);
const entries = (stub: Stub, orderId: string) =>
  one(
    stub,
    `SELECT COUNT(*) AS n FROM journal_entries WHERE source = 'order' AND source_id = '${orderId}'`
  );

describe('a COD fee on the sale journal (workerd + DO)', () => {
  it('goods 10000 + delivery 6000 + COD fee 2000 books one balanced entry; the fee sits on 4020', async () => {
    const store = 'cf-sale';
    const stub = await seed(store);
    const r = val(await op(stub, store, 'journalSale', { orderId: 'o1' }));
    expect(r.posted).toBe(true);
    expect(await entries(stub, 'o1')).toBe(1);
    expect(await credit(stub, '4000')).toBe(10000);
    expect(await credit(stub, '4010')).toBe(6000);
    expect(await credit(stub, '4020')).toBe(2000);
    expect(await credit(stub, '1020')).toBe(-18000);
    expect(
      await one(stub, `SELECT COUNT(*) AS n FROM accounts WHERE code = '4020' AND is_system = 1`)
    ).toBe(1);
    await balanced(stub);
    // idempotent: a second call posts nothing and adds no second 4020 row
    val(await op(stub, store, 'journalSale', { orderId: 'o1' }));
    expect(await entries(stub, 'o1')).toBe(1);
    expect(await credit(stub, '4020')).toBe(2000);
  });

  it('with VAT on goods, delivery and the fee: the fee is credited once, its VAT sits in 2100', async () => {
    const store = 'cf-vat';
    const stub = await seed(store, { tax: 2520 }); // 14% of (10000 + 6000 + 2000)
    expect(val(await op(stub, store, 'journalSale', { orderId: 'o1' })).posted).toBe(true);
    expect(await credit(stub, '2100')).toBe(2520);
    expect(await credit(stub, '4020')).toBe(2000);
    expect(await credit(stub, '1020')).toBe(-20520);
    await balanced(stub);
  });

  it('a cancelled order reverses the whole sale, the fee included', async () => {
    const store = 'cf-reverse';
    const stub = await seed(store);
    val(await op(stub, store, 'journalSale', { orderId: 'o1' }));
    await runInDurableObject(stub, (_i, s) =>
      s.storage.sql.exec(`UPDATE orders SET status = 'cancelled' WHERE id = 'o1'`)
    );
    val(await op(stub, store, 'journalRefund', { orderId: 'o1' }));
    for (const c of ['4000', '4010', '4020', '1020']) expect(await credit(stub, c)).toBe(0);
    await balanced(stub);
  });

  it('a refund outside a return of the whole 18000 is not clamped: the fee is part of what the sale booked', async () => {
    const store = 'cf-amount';
    const stub = await seed(store);
    val(await op(stub, store, 'journalSale', { orderId: 'o1' }));
    const r = val(
      await op(stub, store, 'journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:all',
        amount: 18000,
      })
    );
    expect(r.posted).toBe(1);
    expect(await credit(stub, '1020')).toBe(0);
    expect(await credit(stub, '4090')).toBe(-18000);
    await balanced(stub);
  });

  it('every unit returned and the whole 18000 refunded: the return entry takes the fee back from 4020, not from sales', async () => {
    const store = 'cf-exact';
    const stub = await seed(store);
    val(await op(stub, store, 'journalSale', { orderId: 'o1' }));
    const returnId = val(
      await op(stub, store, 'returnCreate', {
        orderId: 'o1',
        customerId: 'cust',
        type: 'return',
        reason: 'wrong size',
        items: [{ orderItemId: 'i-o1', productId: 'p1', productName: 'Tee', quantity: 2 }],
      })
    ).returnId as string;
    val(await op(stub, store, 'returnStatus', { returnId, status: 'approved', userId: 'u1' }));
    val(await op(stub, store, 'returnStatus', { returnId, status: 'received', userId: 'u1' }));
    val(await op(stub, store, 'returnClaim', { returnId, refundMethod: 'cash' }));
    val(await op(stub, store, 'returnFinish', { returnId, refundMethod: 'cash', userId: 'u1' }));
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(`UPDATE returns SET refund_amount = 18000 WHERE id = ?`, returnId);
      s.storage.sql.exec(`UPDATE payments SET refunded_amount = 18000 WHERE order_id = 'o1'`);
    });
    val(await op(stub, store, 'journalRefund', { orderId: 'o1' }));
    expect(await credit(stub, '4020')).toBe(0);
    expect(await credit(stub, '4010')).toBe(0);
    expect(await credit(stub, '4000')).toBe(0);
    expect(await credit(stub, '1020')).toBe(0);
    await balanced(stub);
  });
});

describe('the missing sale journals of COD-fee orders are backfilled (workerd + DO)', () => {
  it('an order paid 30 days ago: the sweep leaves it (outside its window), the backfill op journals it, a rerun posts nothing', async () => {
    const store = 'cf-backfill';
    const stub = await seed(store, { paidAt: now - 30 * DAY });
    // the hourly sweep's window is 72 h: an old order is outside it
    const sweep = val(
      await op(stub, store, 'journalRepairSales', {
        paidAfterMs: now - 72 * 3_600_000,
        paidBeforeMs: now - 15 * 60_000,
        take: 50,
      })
    );
    expect(sweep.repaired).toEqual([]);
    expect(await entries(stub, 'o1')).toBe(0);
    // the one-off backfill posts through this same op (sale-journal-backfill.ts, `money.journalSale`)
    expect(val(await op(stub, store, 'journalSale', { orderId: 'o1' })).posted).toBe(true);
    expect(await credit(stub, '4020')).toBe(2000);
    await balanced(stub);
    expect(val(await op(stub, store, 'journalSale', { orderId: 'o1' })).entries).toBe(0);
    expect(await entries(stub, 'o1')).toBe(1);
  });

  it('inside the sweep window the repair sweep itself journals a COD-fee order that never got one', async () => {
    const store = 'cf-sweep';
    const stub = await seed(store, { paidAt: now - 3 * 3_600_000 });
    const sweep = val(
      await op(stub, store, 'journalRepairSales', {
        paidAfterMs: now - 72 * 3_600_000,
        paidBeforeMs: now - 15 * 60_000,
        take: 50,
      })
    );
    expect(sweep.failed).toEqual([]);
    expect(sweep.repaired.map((r: { orderId: string }) => r.orderId)).toEqual(['o1']);
    expect(await credit(stub, '4020')).toBe(2000);
    await balanced(stub);
  });
});
