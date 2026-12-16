import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Register row 3238 (AHMAD-LIST-D1-D10 D8, "Yes to D1 to D10"): on a refund of the whole order the merchant chooses whether the delivery
// fee goes back or stays with the shop. Real StoreDO on workerd, the same money operations the return routes call.
// Order: 2 tees at 5000 = 10000 + 6000 delivery = 16000, paid. Every figure is integer piastres, worked out by the server:
//   - no choice made keeps what each method did before: credit in the customer wallet gives the delivery back (16000), cash /
//     bank transfer / record only leave it with the shop (10000);
//   - 'returned' pays 16000 and the books reverse the shipping income (4010) too; 'kept' pays 10000 and 4010 stands;
//   - the refund screen's preview and the completion are the same figure; a partial return and a bad word are not a choice.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const now = Date.now();

async function shop(o: { tax?: number; taxIncluded?: boolean } = {}) {
  const store = `rd-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const call = async (name: string, args: object): Promise<Answer> =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  const val = async (name: string, args: object): Promise<Row> => {
    const a = await call(name, args);
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  const n = async (sql: string, ...p: unknown[]) => Number((await q(sql, ...p))[0]?.n ?? 0);
  await call('cancel', { orderId: 'nope' }); // binds the store
  const tax = o.tax ?? 0;
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Tee', 'tee', 5000, 3, 'active', 2000)`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
    store
  );
  await q(
    `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, tax_included_in_price, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
     VALUES ('o1', ?, 'cust', 'ORD-1', 'delivered', 'paid', 10000, 0, ?, ?, 6000, ?, 0, '{}', '{}', ?, ?, ?)`,
    store,
    tax,
    o.taxIncluded ? 1 : 0,
    o.taxIncluded ? 16000 : 16000 + tax,
    now - 1000,
    now - 1000,
    now - 5000
  );
  await q(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', 'o1', 'p1', 'Tee', 2, 5000, 10000, 2000)`
  );
  await q(
    `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay1', 'o1', 'cod', 'completed', ?, ?, ?)`,
    o.taxIncluded ? 16000 : 16000 + tax,
    now,
    now
  );
  for (const [c, t] of [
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
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
      c,
      store,
      c,
      c,
      t
    );
  expect((await val('journalSale', { orderId: 'o1' })).posted).toBe(true);

  /** a return of `qty` units, received, ready to complete */
  const makeReturn = async (qty: number): Promise<string> => {
    const { returnId } = await val('returnCreate', {
      orderId: 'o1',
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: [{ orderItemId: 'i1', productId: 'p1', productName: 'Tee', quantity: qty }],
    });
    for (const status of ['approved', 'received'])
      await val('returnStatus', { returnId, status, userId: 'u' });
    return returnId as string;
  };
  /** complete it with `method` and the delivery fee choice; what the completion recorded */
  const complete = async (
    returnId: string,
    method: string,
    deliveryFee?: string,
    walletFeature = false
  ) => {
    const args = {
      returnId,
      refundMethod: method,
      walletFeature,
      ...(deliveryFee ? { deliveryFee } : {}),
    };
    await val('returnClaim', args);
    return val('returnFinish', { ...args, userId: 'u' });
  };
  const net = (code: string) =>
    n(
      `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
      code
    );
  const balanced = async () =>
    expect(await n(`SELECT SUM(debit) - SUM(credit) AS n FROM journal_lines`)).toBe(0);
  return { call, val, q, n, makeReturn, complete, net, balanced };
}

describe('delivery fee on a refund of every line (row 3238, D8)', () => {
  it('no choice made: cash leaves the delivery with the shop, as before (10000, 4010 stands)', async () => {
    const s = await shop();
    const done = await s.complete(await s.makeReturn(2), 'cash');
    expect(done.refundAmount).toBe(10000);
    await s.val('journalRefund', { orderId: 'o1' });
    expect(await s.net('4010')).toBe(6000);
    expect(await s.net('4000')).toBe(0);
  });

  it("cash, 'returned': 16000 goes back and the books reverse the shipping income too", async () => {
    const s = await shop();
    const done = await s.complete(await s.makeReturn(2), 'cash', 'returned');
    expect(done.refundAmount).toBe(16000);
    await s.val('journalRefund', { orderId: 'o1' });
    expect(await s.net('4010')).toBe(0);
    expect(await s.net('4000')).toBe(0);
    expect(await s.net('1020')).toBe(0); // the whole sale is out of the cash account
    await s.balanced();
  });

  it("bank transfer: 'returned' is 16000, 'kept' is 10000", async () => {
    const a = await shop();
    expect(
      (await a.complete(await a.makeReturn(2), 'bank_transfer', 'returned')).refundAmount
    ).toBe(16000);
    const b = await shop();
    expect((await b.complete(await b.makeReturn(2), 'bank_transfer', 'kept')).refundAmount).toBe(
      10000
    );
    await b.val('journalRefund', { orderId: 'o1' });
    expect(await b.net('4010')).toBe(6000);
  });

  it('credit in the customer wallet: no choice gives the delivery back (as before), kept holds it back', async () => {
    const dflt = await shop();
    const d = await dflt.complete(await dflt.makeReturn(2), 'store_credit', undefined, true);
    expect(d.walletCredited).toBe(16000);
    const kept = await shop();
    const k = await kept.complete(await kept.makeReturn(2), 'store_credit', 'kept', true);
    expect(k.walletCredited).toBe(10000);
    expect(k.refundAmount).toBe(10000);
    const back = await shop();
    const r = await back.complete(await back.makeReturn(2), 'store_credit', 'returned', true);
    expect(r.walletCredited).toBe(16000);
  });

  it('VAT added on top: returning the delivery returns its VAT too, keeping it keeps that VAT', async () => {
    // VAT 14% on the goods and the delivery: 1400 + 840 = 2240 on 10000 + 6000
    const returned = await shop({ tax: 2240 });
    await returned.q(`UPDATE orders SET taxable_amount = 16000 WHERE id = 'o1'`);
    const r = await returned.complete(await returned.makeReturn(2), 'cash', 'returned');
    expect(r.refundAmount).toBe(18240);
    const kept = await shop({ tax: 2240 });
    await kept.q(`UPDATE orders SET taxable_amount = 16000 WHERE id = 'o1'`);
    const k = await kept.complete(await kept.makeReturn(2), 'cash', 'kept');
    expect(k.refundAmount).toBe(11400); // 10000 + the 1400 VAT of the goods only
  });

  it('the refund screen and the completion are one figure, whichever way the fee goes', async () => {
    const s = await shop();
    const returnId = await s.makeReturn(2);
    const returned = await s.val('analyticsReturnFigures', { returnId, deliveryFee: 'returned' });
    const kept = await s.val('analyticsReturnFigures', { returnId, deliveryFee: 'kept' });
    expect(returned.outside.outside + returned.outside.wallet).toBe(16000);
    expect(kept.outside.outside + kept.outside.wallet).toBe(10000);
    const done = await s.complete(returnId, 'cash', 'returned');
    expect(done.refundAmount).toBe(16000);
  });

  it('a partial return has no delivery fee to choose: one unit is 5000 whatever is sent', async () => {
    const s = await shop();
    const done = await s.complete(await s.makeReturn(1), 'cash', 'returned');
    expect(done.refundAmount).toBe(5000);
  });

  it('a word other than returned or kept is refused, and nothing moves', async () => {
    const s = await shop();
    const returnId = await s.makeReturn(2);
    const a = await s.call('returnClaim', { returnId, refundMethod: 'cash', deliveryFee: 'maybe' });
    expect(a.ok).toBe(false);
    // the claim was rolled back: the return can still be completed
    expect((await s.complete(returnId, 'cash', 'returned')).refundAmount).toBe(16000);
  });
});
