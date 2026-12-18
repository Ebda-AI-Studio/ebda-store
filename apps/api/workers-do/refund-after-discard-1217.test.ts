import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// REFUND-AFTER-DISCARD-1217 (register rows 740, 3353, 3155). Real StoreDO on workerd, the money operations the admin and the
// refund jobs call. The table of sequences is in docs/plans/2026-12-17-refund-after-discard.md; every row below is one of its rows.
// Whatever came before a whole-order refund: a unit goes back to stock at most once and only if it was restocked, the cost that
// comes back is the cost of those units, and the money leaves the account it was really paid out of.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const ORD = '0a7c91d2-aaaa-4aaa-8bbb-000000001217';
const TOTAL = 25650;
const CAP = 5130; // what the cap pays back: 5000 less its share of the discount, plus VAT
const TEE = 10260; // the same for one tee
const now = Date.now();

const decode = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};

/** A delivered, card-paid order of 2 tees (10000, cost 4000) and 1 cap (5000, cost 2000); stock left after it: 3 tees, 4 caps. */
async function world(store: string, paidBy: 'kashier' | 'cod' | 'wallet' | 'instapay' = 'kashier') {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const raw = async (name: string, args: object, key?: string) =>
    (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
  const op = async <T = any>(name: string, args: object, key?: string): Promise<T> =>
    decode<T>(await raw(name, args, key));
  const all = <T = any>(q: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...p).toArray() as T[]);
  await raw('cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (q: string, ...p: unknown[]) => s.storage.sql.exec(q, ...p);
    x(`INSERT INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`, store);
    x(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Tee', 'tee', 10000, 3, 'active'), ('p2', ?, 'Cap', 'cap', 5000, 4, 'active')`,
      store,
      store
    );
    x(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
      store
    );
    x(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES (?, ?, 'cust', 'ORD-1', 'delivered', 'paid', 25000, 2500, 3150, 0, ?, 0, '{}', '{}', ?, ?, ?)`,
      ORD,
      store,
      TOTAL,
      now - 1000,
      now - 1000,
      now - 5000
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES ('i1', ?, 'p1', 'Tee', 2, 10000, 20000, 4000), ('i2', ?, 'p2', 'Cap', 1, 5000, 5000, 2000)`,
      ORD,
      ORD
    );
    if (paidBy === 'wallet') {
      x(`UPDATE orders SET wallet_amount = ?`, TOTAL);
      x(
        `INSERT INTO customer_wallets (id, store_id, customer_id, balance, created_at, updated_at) VALUES ('w', ?, 'cust', 0, ?, ?)`,
        store,
        now,
        now
      );
      x(
        `INSERT INTO wallet_transactions (id, store_id, wallet_id, customer_id, amount, balance_after, type, order_id, idempotency_key, created_at)
         VALUES ('wt', ?, 'w', 'cust', ?, 0, 'order_payment', ?, 'order-payment:1', ?)`,
        store,
        -TOTAL,
        ORD,
        now
      );
    } else
      x(
        `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, created_at, updated_at) VALUES ('pay', ?, ?, 'completed', ?, 'tx-1', ?, ?)`,
        ORD,
        paidBy,
        TOTAL,
        now,
        now
      );
    for (const [c, t] of [
      ['1000', 'asset'],
      ['1010', 'asset'],
      ['1020', 'asset'],
      ['1030', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['2150', 'liability'],
      ['2160', 'liability'],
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
  expect((await op('journalSale', { orderId: ORD })).entries).toBe(2);

  const item = (id: 'i1' | 'i2', quantity: number, restock?: boolean) => ({
    orderItemId: id,
    productId: id === 'i1' ? 'p1' : 'p2',
    productName: id === 'i1' ? 'Tee' : 'Cap',
    quantity,
    ...(restock === undefined ? {} : { restock }),
  });
  type Item = ReturnType<typeof item>;
  const bookReturn = (returnId: string, items: Item[]) =>
    op('journalPartialReturn', {
      orderId: ORD,
      refundKey: returnId,
      items: items.map(i => ({ orderItemId: i.orderItemId, quantity: i.quantity })),
    });
  /** The admin refund of some lines, server side: open -> approve -> receive -> claim -> (provider) -> finish -> the books job. */
  const giveBack = async (
    items: Item[],
    method: string,
    o: { walletFeature?: boolean; book?: boolean } = {}
  ) => {
    const { returnId } = await op('returnCreate', {
      orderId: ORD,
      type: 'refund',
      reason: 'damaged in transit',
      byMerchant: true,
      items,
    });
    await op('returnStatus', { returnId, status: 'approved', userId: 'u' });
    await op('returnStatus', { returnId, status: 'received', userId: 'u' });
    const args = { returnId, refundMethod: method, walletFeature: o.walletFeature === true };
    const plan = await op('returnClaim', args);
    let gatewayRanFullEffects = false;
    if (plan.isGatewayRefund) {
      const itemLevel = plan.partial !== null && !plan.partial.allLinesNowReturned;
      const c = await op('refundBegin', {
        paymentId: 'pay',
        amount: plan.partial.gatewayShare,
        refundKey: `return:${returnId}`,
        itemLevel,
      });
      await op('refundComplete', { claimId: c.claimId, refundId: `rf-${returnId}` });
      gatewayRanFullEffects = c.flipsOrder;
    }
    const done = await op('returnFinish', { ...args, userId: 'u', gatewayRanFullEffects });
    if (gatewayRanFullEffects) await op('journalRefund', { orderId: ORD });
    else if (plan.isFullReturn) await op('journalRefund', { orderId: ORD });
    else if (o.book !== false) await bookReturn(returnId, items);
    return { returnId, items, refundAmount: done.refundAmount as number };
  };
  /** The merchant sets the order to refunded and says how the rest was paid back (`PUT /orders/:id/status`). */
  const refundWhole = async (method = 'other') => {
    await op('refundBook', { orderId: ORD, keepPaymentStatus: true });
    await op('manualRefundRecord', { orderId: ORD, method });
    await op('journalRefund', { orderId: ORD });
  };
  const stock = async () =>
    (await all(`SELECT inventory AS n FROM products ORDER BY id`)).map(r => Number(r.n));
  /** Every account that does not read zero, debit minus credit. */
  const gl = async () =>
    Object.fromEntries(
      (
        await all(
          `SELECT a.code AS code, SUM(l.debit - l.credit) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id
            GROUP BY a.code HAVING SUM(l.debit - l.credit) <> 0 ORDER BY a.code`
        )
      ).map(r => [r.code, Number(r.n)])
    );
  const entries = async () => Number((await all(`SELECT COUNT(*) AS n FROM journal_entries`))[0].n);
  const quote = (items?: object[]) =>
    op('analyticsRefundQuote', { orderId: ORD, ...(items ? { items } : {}) });
  return {
    raw,
    op,
    all,
    item,
    giveBack,
    bookReturn,
    refundWhole,
    stock,
    gl,
    entries,
    quote,
  };
}
type World = Awaited<ReturnType<typeof world>>;

/** The cost of a thrown-away unit stays in cost of goods and never comes back into inventory value. */
const lost = (cost: number) => ({ '1200': -cost, '5000': cost });

const rows: Array<{
  name: string;
  run: (w: World) => Promise<unknown>;
  stock: [number, number];
  gl: Record<string, number>;
}> = [
  {
    name: '1. nothing returned, then the whole order',
    run: w => w.refundWhole(),
    stock: [5, 5],
    gl: {},
  },
  {
    name: '2. cap restocked (cash), then the whole order',
    run: async w => {
      await w.giveBack([w.item('i2', 1, true)], 'cash');
      await w.refundWhole();
    },
    stock: [5, 5],
    gl: { '1010': CAP, '1020': -CAP },
  },
  {
    name: '3. cap thrown away (cash), then the whole order',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'cash');
      await w.refundWhole();
    },
    stock: [5, 4],
    gl: { '1010': CAP, '1020': -CAP, ...lost(2000) },
  },
  {
    name: '4. one tee thrown away (cash), one restocked (card), then the whole order',
    run: async w => {
      await w.giveBack([w.item('i1', 1, false)], 'cash');
      await w.giveBack([w.item('i1', 1, true)], 'original');
      await w.refundWhole();
    },
    stock: [4, 5],
    gl: { '1010': TEE, '1020': -TEE, ...lost(4000) },
  },
  {
    name: '5. every unit back in two returns, the cap thrown away, then the status is set to refunded',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'cash');
      await w.giveBack([w.item('i1', 2, true)], 'cash');
      await w.refundWhole();
    },
    stock: [5, 4],
    gl: { '1010': TOTAL, '1020': -TOTAL, ...lost(2000) },
  },
  {
    name: '6. an amount refund by card, cap thrown away (cash), then the whole order',
    run: async w => {
      const c = await w.op('refundBegin', { paymentId: 'pay', amount: 1000 });
      await w.op('refundComplete', { claimId: c.claimId, refundId: 'rf-amount' });
      await w.op('journalAmountOnlyRefund', {
        orderId: ORD,
        refundKey: 'refund:rf-amount',
        amount: 1000,
      });
      await w.giveBack([w.item('i2', 1, false)], 'cash');
      await w.refundWhole();
    },
    stock: [5, 4],
    gl: { '1010': CAP, '1020': -CAP, ...lost(2000) },
  },
  {
    name: '7. cap thrown away (bank transfer), then the whole order',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'bank_transfer');
      await w.refundWhole();
    },
    stock: [5, 4],
    gl: { '1010': CAP, '1030': -CAP, ...lost(2000) },
  },
  {
    name: '8. cap thrown away (credit in the customer wallet), then the whole order',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'store_credit', { walletFeature: true });
      await w.refundWhole();
    },
    stock: [5, 4],
    gl: { '1010': CAP, '2150': -CAP, ...lost(2000) },
  },
  {
    name: '9. cap thrown away (credit the merchant keeps), then the whole order',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'store_credit');
      await w.refundWhole();
    },
    stock: [5, 4],
    gl: { '1010': CAP, '2160': -CAP, ...lost(2000) },
  },
  {
    name: '10. a return of every line paid in cash, then the status is set to refunded',
    run: async w => {
      await w.giveBack([w.item('i1', 2), w.item('i2', 1)], 'cash');
      await w.refundWhole();
    },
    stock: [5, 5],
    gl: { '1010': TOTAL, '1020': -TOTAL },
  },
  {
    name: '11. cap thrown away (card), then the rest handed back in cash',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'original');
      await w.refundWhole('cash');
    },
    stock: [5, 4],
    gl: { '1010': TOTAL - CAP, '1020': -(TOTAL - CAP), ...lost(2000) },
  },
  {
    name: '12. cap thrown away (card), then the provider refunds the rest of the payment',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'original');
      const c = await w.op('refundBegin', { paymentId: 'pay' });
      expect(c.flipsOrder).toBe(true);
      await w.op('refundComplete', { claimId: c.claimId, refundId: 'rf-rest' });
      await w.op('journalRefund', { orderId: ORD });
    },
    stock: [5, 4],
    gl: lost(2000),
  },
  {
    name: '13. the LAST card return is the thrown-away cap: the provider refund closes the order before the return is finished',
    run: async w => {
      await w.giveBack([w.item('i1', 2, true)], 'original');
      await w.giveBack([w.item('i2', 1, false)], 'original');
      expect((await w.all(`SELECT status FROM orders`))[0].status).toBe('refunded');
    },
    stock: [5, 4],
    gl: lost(2000),
  },
  {
    name: '14. cap thrown away (cash); its books event only runs after the whole order was reversed',
    run: async w => {
      const r = await w.giveBack([w.item('i2', 1, false)], 'cash', { book: false });
      await w.refundWhole();
      await w.bookReturn(r.returnId, r.items);
    },
    stock: [5, 4],
    gl: { '1010': CAP, '1020': -CAP, ...lost(2000) },
  },
  {
    name: '15. the books job runs before the merchant says the rest was handed back in cash',
    run: async w => {
      await w.giveBack([w.item('i2', 1, false)], 'cash');
      await w.op('refundBook', { orderId: ORD, keepPaymentStatus: true });
      await w.op('journalRefund', { orderId: ORD });
      await w.op('manualRefundRecord', { orderId: ORD, method: 'cash' });
    },
    stock: [5, 4],
    gl: { '1010': TOTAL, '1020': -TOTAL, ...lost(2000) },
  },
  {
    name: '16. a do-not-restock return that was opened and never completed, then the whole order',
    run: async w => {
      await w.op('returnCreate', {
        orderId: ORD,
        type: 'refund',
        reason: 'damaged',
        byMerchant: true,
        items: [w.item('i2', 1, false)],
      });
      await w.refundWhole();
    },
    stock: [5, 5],
    gl: {},
  },
];

describe('REFUND-AFTER-DISCARD-1217: returns, then a refund of the whole order', () => {
  it.each(rows.map((r, i) => [r.name, r, i] as const))('%s', async (_name, row, i) => {
    const w = await world(`after-discard-${i}`);
    await row.run(w);
    expect({ stock: await w.stock(), gl: await w.gl() }).toEqual({ stock: row.stock, gl: row.gl });
    // never more money back than was paid
    const q = await w.quote();
    expect(q.refunded).toBeLessThanOrEqual(q.paid);

    // retries and repeated events, with and without an idempotency key, change nothing
    const before = await w.entries();
    for (const key of [undefined, 'again-1217', 'again-1217']) {
      await w.raw('refundBook', { orderId: ORD, keepPaymentStatus: true }, key && `${key}-r`);
      await w.raw('manualRefundRecord', { orderId: ORD, method: 'cash' }, key && `${key}-m`);
      await w.op('journalRefund', { orderId: ORD }, key && `${key}-j`);
    }
    expect({ stock: await w.stock(), gl: await w.gl() }).toEqual({ stock: row.stock, gl: row.gl });
    expect(await w.entries()).toBe(before);
  });

  it('17. the figure shown before a return is the money recorded and the money booked, and the rest is what is left to refund', async () => {
    const w = await world('after-discard-quote');
    const shown = await w.quote([{ orderItemId: 'i2', quantity: 1 }]);
    expect(shown.figures.outside).toEqual({ outside: CAP, wallet: 0 });
    const r = await w.giveBack([w.item('i2', 1, false)], 'cash');
    expect(r.refundAmount).toBe(CAP);
    const booked = await w.all(
      `SELECT SUM(l.credit) AS n FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id WHERE j.source_id = ?`,
      `${ORD}:partial:${r.returnId}`
    );
    expect(Number(booked[0].n)).toBe(CAP);
    expect((await w.quote()).refundable).toBe(TOTAL - CAP);
    await w.refundWhole('cash');
    expect(await w.quote()).toMatchObject({ refunded: TOTAL, refundable: 0 });
  });
});

describe('REFUND-AFTER-DISCARD-1217: other tenders, and a cost the books cannot cover', () => {
  it('24. a cash-on-delivery order paid back in cash needs no account correction: the sale is on that account already', async () => {
    const w = await world('after-discard-cod', 'cod');
    await w.giveBack([w.item('i2', 1, false)], 'cash');
    await w.refundWhole('cash');
    expect(await w.stock()).toEqual([5, 4]);
    expect(await w.gl()).toEqual(lost(2000));
    const tender = await w.all(
      `SELECT 1 FROM journal_entries WHERE substr(source_id, 1, ?) = ?`,
      `${ORD}:refund-tender:`.length,
      `${ORD}:refund-tender:`
    );
    expect(tender).toEqual([]);
  });

  it('25. an order paid from the wallet, one unit paid back in cash: cash goes down, the wallet gets the rest', async () => {
    const w = await world('after-discard-wallet', 'wallet');
    await w.giveBack([w.item('i2', 1, false)], 'cash');
    await w.refundWhole();
    expect(await w.stock()).toEqual([5, 4]);
    expect(await w.gl()).toEqual({ '1020': -CAP, '2150': CAP, ...lost(2000) });
    expect((await w.all(`SELECT balance FROM customer_wallets`))[0].balance).toBe(TOTAL - CAP);
  });

  it('26. a cost raised after the sale: never more is written off than the sale booked, and the refund still goes through', async () => {
    const w = await world('after-discard-clamp');
    await w.giveBack([w.item('i2', 1, false)], 'cash');
    await w.all(`UPDATE order_items SET cost_price = 99999 WHERE id = 'i2'`);
    await w.refundWhole();
    expect(await w.gl()).toEqual({ '1010': CAP, '1020': -CAP, ...lost(10000) });
  });
});

describe('REFUND-AFTER-DISCARD-1217: the line refund only takes units that did not come back yet', () => {
  const lineRefund = (w: World, key: string, id: string, quantity: number) =>
    w.raw('refundBook', {
      orderId: ORD,
      refundKey: key,
      lines: [{ orderItemId: id, quantity }],
    });
  const refused = { ok: false, code: 'INVALID_QUANTITY' };

  it('18. every unit came back through returns: a line refund is refused and nothing moves', async () => {
    const w = await world('line-after-all');
    await w.giveBack([w.item('i2', 1, false)], 'cash');
    await w.giveBack([w.item('i1', 2, true)], 'cash');
    const before = [await w.stock(), await w.gl(), await w.all(`SELECT id FROM order_events`)];
    expect(await lineRefund(w, 'L1', 'i2', 1)).toMatchObject(refused);
    expect(await lineRefund(w, 'L2', 'i1', 1)).toMatchObject(refused);
    expect([await w.stock(), await w.gl(), await w.all(`SELECT id FROM order_events`)]).toEqual(
      before
    );
  });

  it('19. one return of every line (it writes no partial marker): a line refund is refused too', async () => {
    const w = await world('line-after-full');
    await w.giveBack([w.item('i1', 2), w.item('i2', 1)], 'cash');
    expect(await w.stock()).toEqual([5, 5]);
    expect(await lineRefund(w, 'L1', 'i1', 1)).toMatchObject(refused);
    expect(await w.stock()).toEqual([5, 5]);
  });

  it('20. line refund, the same unit again, a return of it, then the whole order: each unit is back once', async () => {
    const w = await world('line-first');
    decode(await lineRefund(w, 'L1', 'i1', 1));
    expect(decode(await lineRefund(w, 'L1', 'i1', 1)).replayed).toBe(true); // the same event again
    expect(await w.stock()).toEqual([4, 4]);
    expect(await lineRefund(w, 'L2', 'i1', 2)).toMatchObject(refused);
    const q = await w.quote();
    expect(q.lines.find((l: any) => l.orderItemId === 'i1').remaining).toBe(1);
    expect(
      await w.raw('returnCreate', {
        orderId: ORD,
        type: 'refund',
        reason: 'x',
        byMerchant: true,
        items: [w.item('i1', 2)],
      })
    ).toMatchObject(refused);
    await w.op('journalPartialReturn', {
      orderId: ORD,
      refundKey: 'L1',
      items: [{ orderItemId: 'i1', quantity: 1 }],
    });
    expect(await w.gl()).toMatchObject({ '1010': TOTAL - TEE, '1200': -6000, '5000': 6000 });
    await w.giveBack([w.item('i1', 1, false)], 'cash');
    await w.refundWhole();
    expect(await w.stock()).toEqual([4, 5]);
    expect(await w.gl()).toEqual({ '1010': TEE, '1020': -TEE, ...lost(4000) });
  });

  it('21. the whole order is refunded while a cash return is being completed: the late completion restocks nothing again', async () => {
    const w = await world('line-race');
    const { returnId } = await w.op('returnCreate', {
      orderId: ORD,
      type: 'refund',
      reason: 'x',
      byMerchant: true,
      items: [w.item('i2', 1, true)],
    });
    await w.op('returnStatus', { returnId, status: 'received', userId: 'u' });
    await w.op('returnClaim', { returnId, refundMethod: 'cash' });
    await w.op('refundBook', { orderId: ORD, keepPaymentStatus: true });
    expect(await w.stock()).toEqual([5, 5]);
    await w.op('returnFinish', { returnId, refundMethod: 'cash', userId: 'u' });
    expect(await w.stock()).toEqual([5, 5]);
  });
});

describe('REFUND-AFTER-DISCARD-1217: the money already left before the units are counted', () => {
  it('the card refund of a return is confirmed, but a unit of the line already came back: the return completes, the stock is clamped, a person is told', async () => {
    const w = await world('money-left');
    const items = [w.item('i1', 2, true)];
    const { returnId } = await w.op('returnCreate', {
      orderId: ORD,
      type: 'refund',
      reason: 'x',
      byMerchant: true,
      items,
    });
    await w.op('returnStatus', { returnId, status: 'received', userId: 'u' });
    const args = { returnId, refundMethod: 'original' };
    const plan = await w.op('returnClaim', args);
    const c = await w.op('refundBegin', {
      paymentId: 'pay',
      amount: plan.partial.gatewayShare,
      refundKey: `return:${returnId}`,
      itemLevel: true,
    });
    await w.op('refundComplete', { claimId: c.claimId, refundId: 'rf-left' });
    // a line refund of one tee written before a return counted them (or by a race): its unit is on the shelf already
    await w.all(
      `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at)
       VALUES ('old', 'money-left', ?, NULL, 'partial_return_restored', NULL, ?, ?)`,
      ORD,
      JSON.stringify({ refundKey: 'OLD', items: [{ orderItemId: 'i1', quantity: 1 }] }),
      now
    );
    await w.all(`UPDATE products SET inventory = inventory + 1 WHERE id = 'p1'`);

    const done = await w.op('returnFinish', { ...args, userId: 'u' });
    expect(done.refundAmount).toBe(2 * TEE);
    expect((await w.all(`SELECT status, refund_amount FROM returns`))[0]).toEqual({
      status: 'completed',
      refund_amount: 2 * TEE,
    });
    expect((await w.all(`SELECT refunded_amount AS n FROM payments`))[0].n).toBe(2 * TEE);
    expect(await w.stock()).toEqual([5, 4]); // 3 left + 2 sold, never 6
    const [mark] = await w.all(
      `SELECT json_extract(metadata, '$.review') AS review FROM order_events WHERE json_extract(metadata, '$.refundKey') = ?`,
      returnId
    );
    expect(mark.review).toBe('quantity_already_returned');
    expect(done.moneyAlerts).toEqual([
      expect.objectContaining({ kind: 'refund_quantity_clamped', orderId: ORD }),
    ]);
    expect((await w.op('returnFinish', { ...args, userId: 'u' })).replayed).toBe(true);
    expect(await w.stock()).toEqual([5, 4]);
  });

  it('a return that lists the same line twice completes after its card refund and gives back both units; a line refund that does is refused', async () => {
    const w = await world('same-line-twice');
    const one = { orderItemId: 'i1', quantity: 1 };
    expect(
      await w.raw('refundBook', { orderId: ORD, refundKey: 'T1', lines: [one, one] })
    ).toMatchObject({ ok: false, code: 'BAD_LINES' });
    expect(await w.stock()).toEqual([3, 4]);
    const r = await w.giveBack([w.item('i1', 1, true), w.item('i1', 1, true)], 'original');
    expect(r.refundAmount).toBe(2 * TEE);
    expect((await w.all(`SELECT status FROM returns`))[0].status).toBe('completed');
    expect(await w.gl()).toMatchObject({ '1010': TOTAL - 2 * TEE });
    expect(await w.stock()).toEqual([5, 4]);
    const [mark] = await w.all(
      `SELECT json_extract(metadata, '$.refundedItems') AS back FROM order_events WHERE json_extract(metadata, '$.refundKey') = ?`,
      r.returnId
    );
    expect(JSON.parse(mark.back)).toEqual([{ orderItemId: 'i1', quantity: 2 }]);
  });
});

// Every door that can give back the rest of an order, each from the same start: 2 tees and 1 cap delivered (3 tees, 4 caps left),
// one tee returned as "do not restock" for cash. Whatever the door, the other tee and the cap come back: 4 tees, 5 caps.
describe('REFUND-AFTER-DISCARD-1217: each door that gives back the rest', () => {
  const REST = TOTAL - TEE;
  const start = async (store: string, paidBy?: 'kashier' | 'cod' | 'instapay') => {
    const w = await world(store, paidBy);
    await w.giveBack([w.item('i1', 1, false)], 'cash');
    expect(await w.stock()).toEqual([3, 4]); // the thrown-away tee did not come back
    return w;
  };
  const inventory = async (w: World) => (await w.gl())['1200'] ?? 0;

  it('door A: the order status is set to refunded (order page, orders list, assistant tools, WhatsApp)', async () => {
    const w = await start('door-status', 'cod');
    await w.refundWhole('cash');
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });

  it('door A, with another order for one tee placed in between: 3 + 1 - 1, not 3 + 2 - 1', async () => {
    const w = await start('door-status-between', 'cod');
    await w.all(`UPDATE products SET inventory = inventory - 1 WHERE id = 'p1'`);
    await w.refundWhole('cash');
    expect(await w.stock()).toEqual([3, 5]);
  });

  it('door B: "refund via provider" for what is left of the card payment', async () => {
    const w = await start('door-provider');
    const c = await w.op('refundBegin', { paymentId: 'pay' });
    await w.op('refundComplete', { claimId: c.claimId, refundId: 'rf-rest' });
    await w.op('refundBook', { orderId: ORD, external: true });
    await w.op('refundBook', { orderId: ORD, keepPaymentStatus: true });
    await w.op('journalRefund', { orderId: ORD });
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });

  it('door C: the provider reports a full refund made in its own dashboard (webhook), twice', async () => {
    const w = await start('door-webhook');
    for (let i = 0; i < 2; i++)
      await w.op('paymentWebhook', {
        input: {
          provider: 'kashier',
          eventId: 'ev-dash',
          providerRef: 'tx-1',
          kind: 'refund',
          status: 'completed',
          amount: TOTAL,
          rawPayload: {},
          refund: { refundId: 'dash-1', status: 'completed', amount: TOTAL },
        },
        confirmed: { kind: 'refund', status: 'SUCCESS' },
      });
    await w.op('journalRefund', { orderId: ORD });
    expect((await w.all(`SELECT status FROM orders`))[0].status).toBe('refunded');
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });

  it('door D: an InstaPay refund of the rest is recorded, then the status is set', async () => {
    const w = await start('door-instapay', 'instapay');
    await w.op('instapayRefundRecord', {
      orderId: ORD,
      referenceKey: 'IPN-1',
      amountMinor: REST,
      record: {},
    });
    await w.op('refundBook', { orderId: ORD, keepPaymentStatus: true });
    await w.op('journalRefund', { orderId: ORD });
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });

  it('door E: the rest comes back as a return paid in cash (returns page, or "partial refund" on the order)', async () => {
    const w = await start('door-return-cash');
    await w.giveBack([w.item('i1', 1, true), w.item('i2', 1, true)], 'cash');
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });

  it('door F: the rest comes back as a return paid to the card, which closes the order', async () => {
    const w = await start('door-return-card');
    await w.giveBack([w.item('i1', 1, true), w.item('i2', 1, true)], 'original');
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });

  it('door G: a line refund of the rest', async () => {
    const w = await start('door-line');
    const lines = [
      { orderItemId: 'i1', quantity: 1 },
      { orderItemId: 'i2', quantity: 1 },
    ];
    await w.op('refundBook', { orderId: ORD, refundKey: 'L1', lines });
    await w.op('journalPartialReturn', { orderId: ORD, refundKey: 'L1', items: lines });
    expect(await w.stock()).toEqual([4, 5]);
    expect(await inventory(w)).toBe(-4000);
  });
});

// Returns paid in cash leave the order `delivered`, so the status could still be set to refunded after everything came back.
describe('REFUND-AFTER-DISCARD-1217: the status is set to refunded when nothing is left', () => {
  const byHand = { orderId: ORD, keepPaymentStatus: true, refuseIfNothingLeft: true };
  const allBack = async (w: World) => {
    await w.giveBack([w.item('i1', 1, false)], 'cash');
    await w.giveBack([w.item('i1', 1, true), w.item('i2', 1, true)], 'cash');
  };

  it('every unit and all the money are back: refused, nothing moves', async () => {
    const w = await world('nothing-left');
    await allBack(w);
    const before = [await w.stock(), await w.gl(), await w.entries()];
    expect(await w.raw('refundBook', byHand)).toMatchObject({
      ok: false,
      code: 'ALREADY_REFUNDED',
      status: 409,
    });
    expect((await w.all(`SELECT status FROM orders`))[0].status).toBe('delivered');
    expect([await w.stock(), await w.gl(), await w.entries()]).toEqual(before);
  });

  for (const door of ['provider', 'instapay'] as const)
    it(`the ${door} refund is refused too: cash already paid everything back`, async () => {
      const w = await world(`nothing-left-${door}`, door === 'provider' ? 'kashier' : 'instapay');
      await allBack(w);
      const state = async () => [
        await w.stock(),
        await w.gl(),
        await w.entries(),
        await w.all(`SELECT status, refunded_amount FROM payments`),
      ];
      const before = await state();
      const answer =
        door === 'provider'
          ? await w.raw('refundBegin', { paymentId: 'pay' })
          : await w.raw('instapayRefundRecord', {
              orderId: ORD,
              referenceKey: 'IPN-3',
              amountMinor: TOTAL,
              record: {},
            });
      expect(answer.ok).toBe(false);
      expect(await state()).toEqual(before);
    });

  it('a caller that does not ask for the refusal (InstaPay, the provider) still closes the order and moves nothing twice', async () => {
    const w = await world('nothing-left-flip');
    await allBack(w);
    const before = [await w.stock(), await w.gl()];
    await w.refundWhole('cash');
    expect((await w.all(`SELECT status FROM orders`))[0].status).toBe('refunded');
    expect([await w.stock(), await w.gl()]).toEqual(before);
  });

  it('all the money is back but goods are still out: allowed, it is the door that restocks them', async () => {
    const w = await world('money-back-goods-out', 'instapay');
    await w.op('instapayRefundRecord', {
      orderId: ORD,
      referenceKey: 'IPN-2',
      amountMinor: TOTAL,
      record: {},
    });
    await w.op('refundBook', byHand);
    expect(await w.stock()).toEqual([5, 5]);
  });

  it('one unit is still out: allowed', async () => {
    const w = await world('one-left');
    await w.giveBack([w.item('i1', 1, false)], 'cash');
    await w.op('refundBook', byHand);
    expect(await w.stock()).toEqual([4, 5]);
  });
});

/** Read-only, per store: whole-order reversals from before this change that have the defect (the same text is in the PR). */
const PAST_DISCARDS = `SELECT o.id AS id, SUM(ri.quantity) AS units, SUM(ri.quantity * COALESCE(oi.cost_price, 0)) AS cost
  FROM orders o JOIN returns r ON r.order_id = o.id JOIN return_items ri ON ri.return_id = r.id JOIN order_items oi ON oi.id = ri.order_item_id
 WHERE o.status IN ('refunded', 'cancelled') AND o.refund_reversed_at < ?1 AND r.status = 'completed'
   AND r.type IN ('return', 'refund') AND ri.condition = 'no_restock'
 GROUP BY o.id`;
const PAST_CASH = `SELECT o.id AS id, r.refund_method AS method, SUM(r.refund_amount) AS amount
  FROM orders o JOIN returns r ON r.order_id = o.id
  JOIN journal_entries s ON s.source = 'order' AND s.source_id = o.id AND s.status = 'reversed'
 WHERE o.status IN ('refunded', 'cancelled') AND o.refund_reversed_at < ?1 AND r.status = 'completed'
   AND r.refund_method IN ('cash', 'bank_transfer')
   AND NOT EXISTS (SELECT 1 FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.entry_id = s.id AND l.debit > 0
                    AND a.code = CASE r.refund_method WHEN 'cash' THEN '1020' ELSE '1030' END)
 GROUP BY o.id, r.refund_method`;

describe('REFUND-AFTER-DISCARD-1217: finding the orders reversed before this change', () => {
  it('27. the read-only queries name the order, the units, their cost and the cash, and only before the given time', async () => {
    const w = await world('after-discard-find');
    await w.giveBack([w.item('i2', 1, false)], 'cash');
    const soon = Date.now() + 60_000;
    expect(await w.all(PAST_DISCARDS, soon)).toEqual([]); // the order still stands
    await w.refundWhole();
    expect(await w.all(PAST_DISCARDS, soon)).toEqual([{ id: ORD, units: 1, cost: 2000 }]);
    expect(await w.all(PAST_CASH, soon)).toEqual([{ id: ORD, method: 'cash', amount: CAP }]);
    expect(await w.all(PAST_DISCARDS, now - 60_000)).toEqual([]);
    expect(await w.all(PAST_CASH, now - 60_000)).toEqual([]);
  });
});

describe('REFUND-AFTER-DISCARD-1217: the nightly books check sees store credit that was never booked (row 3322)', () => {
  const nightly = (w: World) => w.op('journalStaleCount', { day: '2026-12-17', maxAgeHours: 24 });
  const age = (w: World) => w.all(`UPDATE returns SET updated_at = updated_at - 7200000`);

  it('22. a completed store-credit return with no entry is counted; booked, still fresh, or on a refunded order it is not', async () => {
    const w = await world('nightly-credit');
    const r = await w.giveBack([w.item('i2', 1, true)], 'store_credit', { book: false });
    expect((await nightly(w)).storeCreditMissing).toEqual({ refunds: 0, sample: [] }); // its own event may still be queued
    await age(w);
    const entries = await w.entries();
    const seen = await nightly(w);
    expect(seen.storeCreditMissing).toEqual({
      refunds: 1,
      sample: [`${ORD}:partial:${r.returnId}`],
    });
    // the set the repair tool books is unchanged, and the check itself posts nothing
    expect(seen.refundMissing.returns).toBe(0);
    expect(await w.entries()).toBe(entries);
    await w.bookReturn(r.returnId, r.items);
    expect((await nightly(w)).storeCreditMissing.refunds).toBe(0);
  });

  it('23. store credit given outside a return and never booked is counted; a refunded order is settled as a whole', async () => {
    const w = await world('nightly-credit-amount');
    await w.op('refundBook', { orderId: ORD, refundKey: 'SC1', walletCredit: 700 });
    await w.all(`UPDATE wallet_transactions SET created_at = created_at - 7200000`);
    expect((await nightly(w)).storeCreditMissing).toEqual({
      refunds: 1,
      sample: [`${ORD}:partial:SC1`],
    });
    await w.refundWhole();
    expect((await nightly(w)).storeCreditMissing.refunds).toBe(0);
  });
});
