// A backordered line of a PAID order is cancelled (ruling AP-5b(2): the cancel sends no money, the merchant pays it back later).
// The books and the tax documents must show the refund when the money really goes back, and once. On workerd with a real StoreDO,
// through the real operations; the two steps the `order/refunded` jobs run are called with the arguments those jobs use.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, unknown>;

/** Paid by card: Tee x2 (backordered, 2000) + Cap x1 (3000) = 5000. The sale is in the books and has its receipt. */
async function paidOrder() {
  const store = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const op = async (name: string, args: object): Promise<any> => {
    const a = (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const now = Date.now() - 1000;
  await q(
    'INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)',
    store
  );
  for (const [code, type] of [
    ['1000', 'asset'],
    ['1020', 'asset'],
    ['1030', 'asset'],
    ['1200', 'asset'],
    ['2100', 'liability'],
    ['2150', 'liability'],
    ['4000', 'revenue'],
    ['4010', 'revenue'],
    ['4090', 'revenue'],
    ['5000', 'expense'],
  ])
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
      code,
      store,
      code,
      code,
      type
    );
  for (const [id, price, stock] of [
    ['tee', 1000, 0],
    ['cap', 3000, 5],
  ])
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, ?, ?, 'active')`,
      id,
      store,
      id,
      id,
      price,
      stock
    );
  await q(
    `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address, created_at, updated_at)
     VALUES ('o1', ?, 'ORD-1', 'confirmed', 'paid', 5000, 5000, '{}', '{}', ?, ?)`,
    store,
    now,
    now
  );
  await q(
    `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total)
     VALUES ('i1', 'o1', 'tee', 'Tee', 2, 1000, 2000), ('i2', 'o1', 'cap', 'Cap', 1, 3000, 3000)`
  );
  await q(
    `INSERT INTO backorder_lines (id, store_id, order_item_id, product_id, qty, stock_taken) VALUES ('b1', ?, 'i1', 'tee', 2, 2)`,
    store
  );
  await q(
    `INSERT INTO payments (id, order_id, provider, transaction_id, status, amount, currency, paid_at, created_at, updated_at)
     VALUES ('pay1', 'o1', 'paymob', 'tx1', 'completed', 5000, 'EGP', ?, ?, ?)`,
    now,
    now,
    now
  );
  await q(
    `INSERT INTO fiscal_documents (id, store_id, order_id, doc_type, serial, number, issued_at, currency, net_amount, vat_amount, total_amount, payload, retain_until, created_at)
     VALUES ('doc1', ?, 'o1', 'receipt', 1, 'RCT-000001', ?, 'EGP', 5000, 0, 5000, '{"orderNumber":"ORD-1"}', 99999999999999, ?)`,
    store,
    now,
    now
  );
  expect((await op('journalSale', { orderId: 'o1' })).posted).toBe(true);
  return {
    op,
    /** what account `code` holds, debit minus credit */
    held: async (code: string) =>
      (
        await q(
          `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = ?`,
          code
        )
      )[0]!.n,
    refundDocs: () =>
      q(
        `SELECT total_amount AS total FROM fiscal_documents WHERE order_id = 'o1' AND doc_type IN ('credit_note', 'refund_receipt')`
      ),
    /** the merchant cancels the line; then what the order/refunded jobs do for that event */
    cancelLine: async () => {
      const r = await op('backorderCancel', {
        backorderLineId: 'b1',
        reason: 'gone',
        userId: 'u1',
      });
      expect(r).toMatchObject({ refundAmount: 2000, notify: true });
      await op('fiscalRefund', { orderId: 'o1', refundRef: 'backorder:b1', amount: 2000 });
      await op('journalPartialReturn', {
        orderId: 'o1',
        refundKey: 'backorder:b1',
        items: [{ orderItemId: 'i1', quantity: 2 }],
      });
    },
    /** the merchant pays 2000 back through the provider ("refund via provider" with an amount); then the same jobs */
    payBack: async () => {
      const c = await op('refundBegin', { paymentId: 'pay1', amount: 2000 });
      await op('refundComplete', { claimId: c.claimId, refundId: 're1' });
      await op('fiscalRefund', { orderId: 'o1', refundRef: 'refund:re1', amount: 2000 });
      await op('journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:re1',
        amount: 2000,
      });
    },
  };
}

describe('cancelling a backordered line of a paid order', () => {
  it('while nothing was sent back, the money is still in the books and no refund document exists', async () => {
    const s = await paidOrder();
    expect(await s.held('1000')).toBe(5000);
    await s.cancelLine();
    expect(await s.held('1000')).toBe(5000);
    expect(await s.refundDocs()).toEqual([]);
  });

  it('the real refund is booked and documented once, not a second time', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    await s.payBack();
    expect(await s.held('1000')).toBe(3000);
    expect(await s.refundDocs()).toEqual([{ total: 2000 }]);
  });
});

// REFUND-FIXES-1222 (2): "I paid this back" for a cancelled line of a paid order, and the amount window beside it.
describe('recording that a cancelled paid line was paid back by hand', () => {
  type Order = Awaited<ReturnType<typeof paidOrder>>;
  const record = (s: Order, amount: number, method = 'cash') =>
    s.op('backorderPaidBack', { orderId: 'o1', lineId: 'b1', amount, method, reference: 'TR-9' });
  const lines = async (s: Order) => (await s.op('backorderPaybacks', { orderId: 'o1' })).lines;

  it('lists the cancelled line with what is still owed for it', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    expect(await lines(s)).toMatchObject([
      { lineId: 'b1', name: 'Tee', quantity: 2, amount: 2000, owed: 2000, paidBack: null },
    ]);
  });

  it('books and documents the refund only when it is recorded, from the account it left', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    const r = await record(s, 2000);
    expect(r).toMatchObject({
      amount: 2000,
      alreadyRecorded: false,
      refundKey: 'refund:payback:b1',
    });
    await s.op('fiscalRefund', { orderId: 'o1', refundRef: r.refundKey, amount: r.amount });
    await s.op('journalAmountOnlyRefund', {
      orderId: 'o1',
      refundKey: r.refundKey,
      amount: r.amount,
    });
    expect(await s.held('1020')).toBe(-2000);
    expect(await s.refundDocs()).toEqual([{ total: 2000 }]);
    expect(await lines(s)).toMatchObject([
      { owed: 0, paidBack: 2000, method: 'cash', reference: 'TR-9' },
    ]);
  });

  it('once per line: a second press answers the recorded figure, whatever amount it carries', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    await record(s, 2000);
    expect(await record(s, 500)).toMatchObject({ amount: 2000, alreadyRecorded: true });
    expect(await lines(s)).toMatchObject([{ paidBack: 2000, owed: 0 }]);
  });

  // LOOKS-PAGE-4-1223 (25): one record per line, so a lower figure would close the line with money still owed
  it('never less than the line owes, and the line stays open', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    await expect(record(s, 1999)).rejects.toThrow('LINE_PAYBACK_NOT_WHOLE');
    expect(await lines(s)).toMatchObject([{ owed: 2000, paidBack: null }]);
    expect(await s.held('1000')).toBe(5000);
  });

  it('never more than the line owes', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    await expect(record(s, 2001)).rejects.toThrow('LINE_PAYBACK_TOO_HIGH');
  });

  it('money already sent back through the provider is not paid a second time', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    await s.payBack();
    expect(await lines(s)).toMatchObject([{ owed: 0, paidBack: null }]);
    await expect(record(s, 2000)).rejects.toThrow('LINE_PAYBACK_TOO_HIGH');
  });

  it('an order refunded in full meanwhile is closed for it', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    await s.op('refundBook', { orderId: 'o1' });
    expect(await s.op('backorderPaybacks', { orderId: 'o1' })).toMatchObject({ closed: true });
    await expect(record(s, 2000)).rejects.toThrow('ORDER_ALREADY_REVERSED');
  });

  it.each([
    ['cash', '1020'],
    ['bank_transfer', '1030'],
  ])(
    'paid back by hand (%s), then the whole order marked refunded the same way: all of it left that account',
    async (method, account) => {
      const s = await paidOrder();
      await s.cancelLine();
      const r = await record(s, 2000, method);
      await s.op('journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: r.refundKey,
        amount: r.amount,
      });
      await s.op('manualRefundRecord', { orderId: 'o1', method });
      await s.op('journalRefund', { orderId: 'o1' });
      expect(await s.held(account)).toBe(-5000);
      expect(await s.held('1000')).toBe(5000);
    }
  );

  it('a lowered amount recorded as cash, then the rest marked refunded: the same', async () => {
    const s = await paidOrder();
    await s.op('refundBook', { orderId: 'o1', refundKey: 'part-1', method: 'cash', amount: 2000 });
    await s.op('journalAmountOnlyRefund', { orderId: 'o1', refundKey: 'part-1', amount: 2000 });
    await s.op('manualRefundRecord', { orderId: 'o1', method: 'cash' });
    await s.op('journalRefund', { orderId: 'o1' });
    expect(await s.held('1020')).toBe(-5000);
    expect(await s.held('1000')).toBe(5000);
  });

  it('a lowered card amount (item level) on such an order is booked and documented once', async () => {
    const s = await paidOrder();
    await s.cancelLine();
    const c = await s.op('refundBegin', { paymentId: 'pay1', amount: 1200, itemLevel: true });
    await s.op('refundComplete', { claimId: c.claimId, refundId: 're2' });
    for (let i = 0; i < 2; i++) {
      await s.op('fiscalRefund', { orderId: 'o1', refundRef: 'refund:re2', amount: 1200 });
      await s.op('journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:re2',
        amount: 1200,
      });
    }
    expect(await s.held('1000')).toBe(3800);
    expect(await s.refundDocs()).toEqual([{ total: 1200 }]);
  });
});
