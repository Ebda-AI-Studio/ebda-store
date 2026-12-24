import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// REFUND-LIKE-SHOPIFY-1221 on real workerd: a refund sized by AMOUNT (lowered, goodwill, delivery fee, store credit) is booked in ONE
// DO section: the ceilings, the shipping cap, the wallet credit + its liability, the loyalty clawback proportional to the amount, the
// books by the refund's own method, idempotent replay, and one store can never touch another's order.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (
  stub: ReturnType<typeof stubFor>,
  store: string,
  name: string,
  args: object,
  key?: string
) => (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
const val = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};
const code = (a: Answer) => (a.ok ? 'ok' : a.code);
const num = (stub: ReturnType<typeof stubFor>, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);

const now = Date.now();
/** A delivered, paid order: 2 tees (10000) + 1 cap (5000), shipping 2000, total 25650; the shopper earned 100 loyalty points on it. */
async function seed(store: string) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const x = (sql: string, ...p: unknown[]) => s.storage.sql.exec(sql, ...p);
    x(
      `INSERT INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES (?, 1, '{}')`,
      store
    );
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
       VALUES ('o1', ?, 'cust', 'ORD-1', 'delivered', 'paid', 25000, 2500, 3150, 2000, 25650, 0, '{}', '{}', ?, ?, ?)`,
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
    x(
      `INSERT INTO loyalty_points (id, store_id, customer_id, points, total_earned, total_redeemed, tier, created_at, updated_at) VALUES ('lp1', ?, 'cust', 100, 100, 0, 'bronze', ?, ?)`,
      store,
      now,
      now
    );
    x(
      `INSERT INTO loyalty_transactions (id, store_id, customer_id, order_id, type, points, description, created_at) VALUES ('lt1', ?, 'cust', 'o1', 'earn_purchase', 100, 'earn', ?)`,
      store,
      now
    );
    for (const [c, t] of [
      ['1000', 'asset'],
      ['1020', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['2150', 'liability'],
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
    x(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status, created_at) VALUES ('e1', ?, 'JE-e1', ?, 'order', 'o1', 'posted', ?)`,
      store,
      now,
      now
    );
    for (const [i, [a, d, c]] of (
      [
        ['1000', 25650, 0],
        ['4000', 0, 22500],
        ['2100', 0, 3150],
      ] as Array<[string, number, number]>
    ).entries())
      x(
        `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, created_at) VALUES (?, 'e1', ?, ?, ?, ?)`,
        `e1-${i}`,
        `a${a}`,
        d,
        c,
        now
      );
  });
  return stub;
}
const points = (stub: ReturnType<typeof stubFor>) =>
  num(stub, `SELECT points AS n FROM loyalty_points WHERE customer_id = 'cust'`);
const walletBalance = (stub: ReturnType<typeof stubFor>) =>
  num(
    stub,
    `SELECT COALESCE(SUM(balance), 0) AS n FROM customer_wallets WHERE customer_id = 'cust'`
  );
/** credit minus debit of one account over the entries of one refund key */
const booked = (stub: ReturnType<typeof stubFor>, key: string, acct: string) =>
  num(
    stub,
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS n FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
       JOIN accounts a ON a.id = l.account_id WHERE j.source_id = 'o1:partial:${key}' AND a.code = '${acct}'`
  );

describe('REFUND-LIKE-SHOPIFY-1221: a refund sized by amount', () => {
  it('the quote says how much of the delivery fee is still refundable', async () => {
    const stub = await seed('s-quote');
    const q = val(await op(stub, 's-quote', 'analyticsRefundQuote', { orderId: 'o1' }));
    expect(q.shipping).toBe(2000);
    expect(q.shippingRefundable).toBe(2000);
    val(
      await op(stub, 's-quote', 'refundBook', {
        orderId: 'o1',
        refundKey: 'refund:adm-1',
        amount: 1500,
        shipping: 1500,
        method: 'cash',
      })
    );
    const q2 = val(await op(stub, 's-quote', 'analyticsRefundQuote', { orderId: 'o1' }));
    expect(q2.shippingRefundable).toBe(500);
    expect(q2.refundable).toBe(25650 - 1500);
  });

  it('the shipping part can never exceed the shipping paid, across refunds', async () => {
    const stub = await seed('s-ship');
    const book = (n: number, shipping: number) =>
      op(stub, 's-ship', 'refundBook', {
        orderId: 'o1',
        refundKey: `refund:adm-${n}`,
        amount: shipping,
        shipping,
        method: 'cash',
      });
    expect(code(await book(1, 1200))).toBe('ok');
    expect(code(await book(2, 1000))).toBe('SHIPPING_EXCEEDS_PAID'); // 800 left
    expect(code(await book(3, 800))).toBe('ok');
    expect(code(await book(4, 1))).toBe('SHIPPING_EXCEEDS_PAID');
  });

  it('store credit: the wallet gets the amount, the books owe it on 2150, never the cash account', async () => {
    const stub = await seed('s-credit');
    const r = val(
      await op(stub, 's-credit', 'refundBook', {
        orderId: 'o1',
        refundKey: 'refund:adm-sc',
        walletCredit: 6000,
        method: 'store_credit',
      })
    );
    expect(r.walletCredited).toBe(6000);
    expect(await walletBalance(stub)).toBe(6000);
    val(
      await op(stub, 's-credit', 'journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:adm-sc',
        amount: 6000,
      })
    );
    expect(await booked(stub, 'refund:adm-sc', '2150')).toBe(6000);
    expect(await booked(stub, 'refund:adm-sc', '1000')).toBe(0);
  });

  it('cash is booked on the cash account of the refund, not the sale tender', async () => {
    const stub = await seed('s-cash');
    val(
      await op(stub, 's-cash', 'refundBook', {
        orderId: 'o1',
        refundKey: 'refund:adm-c',
        amount: 3000,
        method: 'cash',
      })
    );
    val(
      await op(stub, 's-cash', 'journalAmountOnlyRefund', {
        orderId: 'o1',
        refundKey: 'refund:adm-c',
        amount: 3000,
      })
    );
    expect(await booked(stub, 'refund:adm-c', '1020')).toBe(3000);
    expect(await booked(stub, 'refund:adm-c', '1000')).toBe(0);
  });

  it('the loyalty clawback follows the amount refunded: floor(earned * amount / total)', async () => {
    const stub = await seed('s-loyal');
    val(
      await op(stub, 's-loyal', 'refundBook', {
        orderId: 'o1',
        refundKey: 'refund:adm-l',
        amount: 6000,
        method: 'cash',
      })
    );
    // floor(100 * 6000 / 25650) = 23
    expect(await points(stub)).toBe(100 - 23);
  });

  it('a return of lines claws back by the money paid back, not the lines gross value', async () => {
    const stub = await seed('s-lines');
    val(
      await op(stub, 's-lines', 'refundBook', {
        orderId: 'o1',
        refundKey: 'ret-1',
        lines: [{ orderItemId: 'i2', quantity: 1 }],
        external: true,
        loyaltyAmount: 4000,
      })
    );
    // floor(100 * 4000 / 25650) = 15 (by the lines' 5000 it would be 19)
    expect(await points(stub)).toBe(100 - 15);
  });

  it('a replay of the same refund key books nothing twice', async () => {
    const stub = await seed('s-replay');
    const args = {
      orderId: 'o1',
      refundKey: 'refund:adm-r',
      walletCredit: 5000,
      method: 'store_credit',
    };
    const first = val(await op(stub, 's-replay', 'refundBook', args, 'idem-key-0001'));
    const sameKey = val(await op(stub, 's-replay', 'refundBook', args, 'idem-key-0001'));
    const second = val(await op(stub, 's-replay', 'refundBook', args, 'idem-key-0002')); // a new op key, the same refund
    expect(first.replayed).toBeFalsy();
    expect(second.replayed).toBe(true);
    expect(sameKey.walletCredited).toBe(first.walletCredited);
    expect(await walletBalance(stub)).toBe(5000);
    expect(await points(stub)).toBe(100 - Math.floor((100 * 5000) / 25650));
  });

  it('two refunds that together exceed what was paid: exactly one wins', async () => {
    const stub = await seed('s-race');
    const rs = await Promise.all(
      [1, 2].map(n =>
        op(stub, 's-race', 'refundBook', {
          orderId: 'o1',
          refundKey: `refund:adm-race-${n}`,
          amount: 20000,
          method: 'cash',
        })
      )
    );
    expect(rs.map(code).sort()).toEqual(['REFUND_EXCEEDS_ORDER', 'ok']);
  });

  const cap = [{ orderItemId: 'i2', quantity: 1 }];
  const both = [{ orderItemId: 'i1', quantity: 2 }, ...cap];

  it('a line refunded to the card by a lowered amount is closed: it cannot be refunded again', async () => {
    const stub = await seed('s-claim');
    const book = (n: number) =>
      op(stub, 's-claim', 'refundBook', {
        orderId: 'o1',
        refundKey: `refund:adm-${n}`,
        amount: 4500,
        method: 'original_payment',
        claimItems: cap,
      });
    expect(code(await book(1))).toBe('ok');
    expect(code(await book(2))).toBe('INVALID_QUANTITY');
    const q = val(await op(stub, 's-claim', 'analyticsRefundQuote', { orderId: 'o1' }));
    expect(q.lines.find((l: { orderItemId: string }) => l.orderItemId === 'i2').remaining).toBe(0);
    const again = await op(stub, 's-claim', 'analyticsRefundQuote', { orderId: 'o1', items: cap });
    expect(code(again)).toBe('INVALID_QUANTITY');
  });

  it('a card refund holds its lines before the provider call, and gives them back when nothing went out', async () => {
    const stub = await seed('s-hold');
    const hold = (n: number) =>
      op(stub, 's-hold', 'refundFeeHold', {
        orderId: 'o1',
        refundKey: `refund:adm-${n}`,
        shipping: 0,
        items: cap,
      });
    expect(val(await hold(1)).held).toBe(true);
    expect(val(await hold(1)).held).toBe(false);
    expect(code(await hold(2))).toBe('INVALID_QUANTITY');
    val(await op(stub, 's-hold', 'refundFeeRelease', { orderId: 'o1', refundKey: 'refund:adm-1' }));
    expect(val(await hold(2)).held).toBe(true);
  });

  it('a retry of a card refund whose hold answer was lost gets its own lines and fee; another refund does not', async () => {
    const stub = await seed('s-retry');
    const hold = { orderId: 'o1', refundKey: 'refund:adm-1', shipping: 2000, items: cap };
    expect(val(await op(stub, 's-retry', 'refundFeeHold', hold)).held).toBe(true);
    const quote = (refundKey: string) =>
      op(stub, 's-retry', 'analyticsRefundQuote', { orderId: 'o1', items: cap, refundKey });
    expect(val(await quote('refund:adm-1')).shippingRefundable).toBe(2000);
    expect(code(await quote('refund:adm-2'))).toBe('INVALID_QUANTITY');
    expect(val(await op(stub, 's-retry', 'refundFeeHold', hold)).held).toBe(false);
  });

  it('a retry that asks for more lines holds them all', async () => {
    const stub = await seed('s-grow');
    const hold = (refundKey: string, items: object) =>
      op(stub, 's-grow', 'refundFeeHold', { orderId: 'o1', refundKey, shipping: 0, items });
    val(await hold('refund:adm-1', cap));
    val(await hold('refund:adm-1', [{ orderItemId: 'i1', quantity: 2 }]));
    expect(code(await hold('refund:adm-2', cap))).toBe('INVALID_QUANTITY');
    expect(code(await hold('refund:adm-2', [{ orderItemId: 'i1', quantity: 1 }]))).toBe(
      'INVALID_QUANTITY'
    );
  });

  it('a line closed by an amount refund cannot be opened as a return', async () => {
    const stub = await seed('s-return');
    const amount = { orderId: 'o1', amount: 4500, method: 'cash', claimItems: cap };
    val(await op(stub, 's-return', 'refundBook', { ...amount, refundKey: 'refund:adm-1' }));
    const r = await op(stub, 's-return', 'returnCreate', {
      orderId: 'o1',
      type: 'refund',
      reason: 'damaged',
      byMerchant: true,
      items: [{ orderItemId: 'i2', productId: 'p2', productName: 'Cap', quantity: 1 }],
    });
    expect(code(r)).toBe('INVALID_QUANTITY');
  });

  it('two refunds of the same line at the same moment: exactly one wins', async () => {
    const stub = await seed('s-race-line');
    const book = (n: number) =>
      op(stub, 's-race-line', 'refundBook', {
        orderId: 'o1',
        refundKey: `refund:adm-${n}`,
        amount: 4500,
        method: 'cash',
        claimItems: cap,
      });
    const both2 = await Promise.all([book(1), book(2)]);
    expect(both2.map(code).sort()).toEqual(['INVALID_QUANTITY', 'ok']);
  });

  it('a card claim released late frees the lines and the fee held for that attempt', async () => {
    const stub = await seed('s-late');
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO payments (id, order_id, provider, status, amount, transaction_id, paid_at, created_at, updated_at) VALUES ('pay1', 'o1', 'paymob', 'completed', 25650, 'tx1', ?, ?, ?)`,
        now,
        now,
        now
      );
    });
    val(
      await op(stub, 's-late', 'refundFeeHold', {
        orderId: 'o1',
        refundKey: 'refund:adm-1',
        shipping: 2000,
        items: cap,
        attemptKey: 'attempt-1',
      })
    );
    const claim = val(
      await op(stub, 's-late', 'refundBegin', {
        paymentId: 'pay1',
        amount: 4500,
        attemptKey: 'attempt-1',
        itemLevel: true,
      })
    );
    val(
      await op(stub, 's-late', 'refundRelease', {
        claimId: claim.claimId,
        reason: 'provider_rejected',
      })
    );
    const q = val(await op(stub, 's-late', 'analyticsRefundQuote', { orderId: 'o1', items: cap }));
    expect(q.shippingRefundable).toBe(2000);
  });

  it('lines that cover the whole order: the quote gives the figure with the fee kept and with it given back', async () => {
    const stub = await seed('s-fee');
    const q = val(
      await op(stub, 's-fee', 'analyticsRefundQuote', {
        orderId: 'o1',
        items: both,
        walletFeature: true,
      })
    );
    const total = (f: { outside: number; wallet: number }) => f.outside + f.wallet;
    const { kept, returned } = q.feeFigures;
    expect(total(returned.storeCredit) - total(kept.storeCredit)).toBe(2000);
    expect(total(kept.outside)).toBe(q.estimate);
  });

  it('two stores: another store cannot refund or credit this store order', async () => {
    await seed('s-own');
    const other = stubFor('s-other');
    await op(other, 's-other', 'cancel', { orderId: 'nope' });
    const a = await op(other, 's-other', 'refundBook', {
      orderId: 'o1',
      refundKey: 'refund:adm-x',
      walletCredit: 5000,
      method: 'store_credit',
    });
    expect(code(a)).toBe('ORDER_NOT_FOUND');
    expect(await walletBalance(stubFor('s-own'))).toBe(0);
  });
});
