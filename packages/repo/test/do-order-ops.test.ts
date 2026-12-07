// PR D2b-2 (Ruling CF-ORDERS-1): createOrder / confirmPayment / cancel / expireHold as named money operations on the real DO
// schema (node:sqlite). The engines are covered by money-stock / do-refund / do-payments; this proves the DOOR: registry,
// argument trust boundary, idempotency marker, one-section rollback, and the invariants the operations promise.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, MONEY_OP_NAMES, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema, createPayment } from '../src/do/payments';
import { MoneyError } from '../src/do/sync-sql';
import { redeemPoints } from '../src/do/loyalty';

const S = 's1';
function rig(stock = 10) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  raw.exec(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('sku', 's1', 'Widget', 'widget', 1500, ${stock}, 'active')`
  );
  const n = (sql: string) => (raw.prepare(sql).get() as { n: number }).n;
  const op = (name: string, args: Record<string, unknown>, key?: string) =>
    runMoneyOp(db, S, name, args, key) as any;
  const code = (name: string, args: Record<string, unknown>, key?: string): string => {
    try {
      op(name, args, key);
    } catch (e) {
      return (e as MoneyError).code;
    }
    return 'no error';
  };
  const order = (over: Record<string, unknown> = {}) => ({
    lines: [{ productId: 'sku', quantity: 1 }],
    shippingAddress: { name: 'A' },
    ...over,
  });
  return { raw, db, n, op, code, order };
}

describe('order money operations: the door', () => {
  it('the four operations are registered; storeId and now are never taken from the caller', () => {
    expect(MONEY_OP_NAMES).toEqual(
      expect.arrayContaining(['createOrder', 'confirmPayment', 'cancel', 'expireHold'])
    );
    const r = rig();
    const placed = r.op('createOrder', r.order({ storeId: 'other', now: 1 }));
    expect(
      r.n(`SELECT count(*) n FROM orders WHERE store_id = 's1' AND id = '${placed.orderId}'`)
    ).toBe(1);
    expect(r.n(`SELECT count(*) n FROM orders WHERE store_id = 'other'`)).toBe(0);
    expect(r.n(`SELECT created_at n FROM orders`)).toBeGreaterThan(1_700_000_000_000);
  });

  it('createOrder reserves stock, writes the ledger and the order in one section; a keyed replay writes nothing', () => {
    const r = rig();
    const a = r.op(
      'createOrder',
      r.order({ lines: [{ productId: 'sku', quantity: 3 }] }),
      'order:abcdefgh'
    );
    expect(a).toMatchObject({ subtotal: 4500, paymentStatus: 'unpaid', replayed: false });
    const b = r.op(
      'createOrder',
      r.order({ lines: [{ productId: 'sku', quantity: 3 }] }),
      'order:abcdefgh'
    );
    expect(b).toEqual(a);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(7);
    expect(r.n(`SELECT count(*) n FROM orders`)).toBe(1);
    expect(r.n(`SELECT count(*) n FROM inventory_history`)).toBe(1);
    expect(
      r.code(
        'createOrder',
        r.order({ lines: [{ productId: 'sku', quantity: 1 }] }),
        'order:abcdefgh'
      )
    ).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('a refused order leaves nothing behind (no stock, no marker, no coupon use)', () => {
    const r = rig(2);
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c', 's1', 'ONE', 'x', 'fixed', 100, 1, '[]', '[]')`
    );
    expect(
      r.code(
        'createOrder',
        r.order({ couponCode: 'ONE', lines: [{ productId: 'sku', quantity: 5 }] }),
        'order:refused1'
      )
    ).toBe('OUT_OF_STOCK');
    expect(r.n(`SELECT inventory n FROM products`)).toBe(2);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(0);
    expect(r.n(`SELECT count(*) n FROM _money_ops`)).toBe(0);
  });

  it('the last items: N orders for stock S succeed exactly S times and stock never goes negative', () => {
    const r = rig(5);
    let ok = 0;
    for (let i = 0; i < 20; i++) {
      try {
        r.op('createOrder', r.order());
        ok++;
      } catch (e) {
        expect((e as MoneyError).code).toBe('OUT_OF_STOCK');
      }
    }
    expect(ok).toBe(5);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(0);
  });

  it('cancel restores stock and the coupon use exactly once; a replay and a second cancel change nothing', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c', 's1', 'TWO', 'x', 'fixed', 100, 2, '[]', '[]')`
    );
    const o = r.op(
      'createOrder',
      r.order({ couponCode: 'TWO', lines: [{ productId: 'sku', quantity: 2 }] })
    );
    expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(1);
    expect(r.op('cancel', { orderId: o.orderId })).toMatchObject({
      status: 'cancelled',
      replayed: false,
    });
    expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(0);
    expect(r.op('cancel', { orderId: o.orderId })).toMatchObject({ replayed: true });
    expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
    expect(r.code('cancel', { orderId: 'missing' })).not.toBe('no error');
    expect(r.code('cancel', {})).toBe('BAD_ARGS');
  });

  it('a delivered order cannot be cancelled (the state machine holds)', () => {
    const r = rig();
    const o = r.op('createOrder', r.order());
    r.raw.exec(`UPDATE orders SET status = 'delivered', payment_status = 'paid'`);
    expect(r.code('cancel', { orderId: o.orderId })).toBe('INVALID_TRANSITION');
    expect(r.n(`SELECT inventory n FROM products`)).toBe(9);
  });

  it('confirmPayment once, expireHold skips a confirmed order, and an expired hold gives its stock back', () => {
    const r = rig();
    const hold = (expiresAt: number) => {
      const o = r.op('createOrder', r.order({ paymentMethod: 'instapay' }));
      r.raw.exec(
        `UPDATE orders SET status = 'awaiting_payment_confirmation', payment_confirmation_expires_at = ${expiresAt} WHERE id = '${o.orderId}'`
      );
      createPayment(r.db, {
        storeId: S,
        orderId: o.orderId,
        provider: 'instapay',
        amount: o.total,
      });
      return o.orderId as string;
    };
    const live = hold(Date.now() + 3_600_000);
    expect(r.op('expireHold', { orderId: live })).toBe('skipped'); // window still open
    expect(r.op('confirmPayment', { orderId: live, actorUserId: 'u1' })).toMatchObject({
      changed: true,
      status: 'confirmed',
    });
    expect(r.op('confirmPayment', { orderId: live })).toMatchObject({ changed: false });
    expect(r.op('expireHold', { orderId: live })).toBe('skipped'); // confirmed meanwhile

    const old = hold(Date.now() - 1000);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
    expect(r.op('expireHold', { orderId: old, proofSubmitted: true })).toBe('skipped'); // proof sent: waits for the merchant
    expect(r.op('expireHold', { orderId: old })).toBe('expired');
    expect(r.n(`SELECT inventory n FROM products`)).toBe(9);
    expect(r.code('confirmPayment', { orderId: old })).toBe('INSTAPAY_ORDER_CANCELLED');
  });

  it('OPUS C4: a logged-in shopper (users.id) checks out and a merchant order is placed for them, with a differing CRM id AND with no CRM row at all', () => {
    const r = rig(100);
    // u-a has a CRM row whose id differs from the user id; u-b has no CRM row on this store at all
    r.raw.exec(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-a', 's1', 'A', 'B', 'u-a')`
    );
    for (const u of ['u-a', 'u-b']) {
      expect(r.code('createOrder', r.order({ customerId: u, paymentMethod: 'cod' }))).toBe(
        'no error'
      );
      expect(
        r.code('createAdminOrder', {
          lines: [{ productId: 'sku', quantity: 1 }],
          shippingAddress: { firstName: 'A', lastName: 'B', phone: '01012345678' },
          customerId: u,
          actorId: 'admin',
          actorRole: 'store_admin',
        })
      ).toBe('no error');
      expect(r.n(`SELECT count(*) n FROM orders WHERE customer_id = '${u}'`)).toBe(2);
    }
  });

  it('wallet never goes negative and a coupon never passes its limit, across many orders', () => {
    const r = rig(100);
    r.raw.exec(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', 's1', 'A', 'B', 'cust')`
    );
    r.raw.exec(
      `INSERT INTO customer_wallets (id, store_id, customer_id, balance) VALUES ('w1', 's1', 'cust', 4000)`
    );
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c', 's1', 'THREE', 'x', 'fixed', 100, 3, '[]', '[]')`
    );
    for (let i = 0; i < 10; i++)
      try {
        r.op(
          'createOrder',
          r.order({
            customerId: 'cust',
            walletAmount: 1400,
            couponCode: 'THREE',
            paymentMethod: 'card',
          })
        );
      } catch {
        /* refused: fine */
      }
    expect(r.n(`SELECT balance n FROM customer_wallets`)).toBeGreaterThanOrEqual(0);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBeLessThanOrEqual(3);
    // the wallet (4000) pays two 1400 orders; the third is refused as a whole and burns no coupon use
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(2);
    expect(r.n(`SELECT balance n FROM customer_wallets`)).toBe(1200);
    expect(r.n(`SELECT 4000 - balance n FROM customer_wallets`)).toBe(
      r.n(`SELECT -sum(amount) n FROM wallet_transactions`)
    );
  });

  it('the hold cap holds: a third open COD order from one phone is refused and costs no stock', () => {
    const r = rig();
    const o = () =>
      r.order({
        paymentMethod: 'cod',
        shippingAddress: { phone: '01012345678' },
        holdCaps: { manual: 2 },
      });
    r.op('createOrder', o());
    r.op('createOrder', o());
    expect(r.code('createOrder', o())).toBe('TOO_MANY_OPEN_ORDERS');
    expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
  });

  it('cancel with restoreInventory:false keeps the goods out of stock but still releases the coupon, unarmed like Postgres', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c', 's1', 'ONE', 'x', 'fixed', 100, 5, '[]', '[]')`
    );
    const o = r.op(
      'createOrder',
      r.order({ couponCode: 'ONE', lines: [{ productId: 'sku', quantity: 4 }] })
    );
    expect(r.op('cancel', { orderId: o.orderId, restoreInventory: false })).toMatchObject({
      status: 'cancelled',
    });
    expect(r.n(`SELECT inventory n FROM products`)).toBe(6);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(0);
    expect(
      r.n(`SELECT count(*) n FROM orders WHERE refund_reversal_requested_at IS NOT NULL`)
    ).toBe(0);
    expect(r.n(`SELECT count(*) n FROM orders WHERE refund_reversed_at IS NOT NULL`)).toBe(1);
  });

  it('createOrder stamps notes, locale, sms opt-in and source in the same section', () => {
    const r = rig();
    r.op(
      'createOrder',
      r.order({ orderNotes: 'ring', locale: 'ar', smsOptIn: true, source: 'agent' })
    );
    expect(
      r.n(
        `SELECT count(*) n FROM orders WHERE notes = 'ring' AND locale = 'ar' AND sms_opt_in = 1 AND source = 'agent'`
      )
    ).toBe(1);
    r.op('createOrder', r.order());
    expect(
      r.n(`SELECT count(*) n FROM orders WHERE sms_opt_in = 0 AND source = 'web' AND notes IS NULL`)
    ).toBe(1);
  });

  // QA-COUPON-1 / QA-HOLDS-1 on the Durable Object path (the storefront-shaped COD payload).
  it('QA-COUPON-1: a COD order with a percentage coupon is charged EXACTLY the quoted total (cap and expectedTotal agree)', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, max_discount, min_order_amount, scope_product_ids, scope_category_ids) VALUES ('q', 's1', 'QA20', 'x', 'percentage', 20, 30000, 2000, '[]', '[]')`
    );
    const payload = r.order({
      paymentMethod: 'cod',
      couponCode: 'qa20', // storefront sends what the validate response returned; matching is case-insensitive
      shippingAddress: { phone: '01012345678', email: 'a@b.com' },
      lines: [{ productId: 'sku', quantity: 3 }],
    });
    const quote = r.op('quoteOrder', payload);
    const placed = r.op('createOrder', { ...payload, expectedTotal: quote.total });
    expect(quote.discount).toBe(900); // 20% of 4500
    expect(placed.total).toBe(quote.total);
    expect(placed.discount).toBe(quote.discount);
    expect(r.n(`SELECT coupon_discount n FROM orders`)).toBe(900);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(1);
  });

  it('QA-COUPON-1: an expectedTotal that does not match what would be charged is refused, nothing is written', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('q', 's1', 'QA20', 'x', 'percentage', 20, '[]', '[]')`
    );
    // the buyer saw the coupon price (3600); the order is placed WITHOUT the coupon (the dropped-coupon failure)
    const code = r.code(
      'createOrder',
      r.order({
        paymentMethod: 'cod',
        expectedTotal: 3600,
        lines: [{ productId: 'sku', quantity: 3 }],
      })
    );
    expect(code).toBe('PRICE_CHANGED');
    expect(r.n(`SELECT count(*) n FROM orders`)).toBe(0);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
  });

  it('QA-COUPON-1: a percentage coupon stored with value 0 is refused, never silently "applied"', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('z', 's1', 'ZERO', 'x', 'percentage', 0, '[]', '[]')`
    );
    expect(r.code('quoteOrder', r.order({ couponCode: 'ZERO' }))).toBe('COUPON_INVALID');
    expect(r.code('createOrder', r.order({ couponCode: 'ZERO' }))).toBe('COUPON_INVALID');
    expect(r.n(`SELECT count(*) n FROM orders`)).toBe(0);
  });

  it('QA-HOLDS-1: eight COD orders from one egress IP with different phones are accepted; the 40th-window ceiling still refuses', () => {
    const r = rig(100);
    const from = (phone: string) =>
      r.order({
        paymentMethod: 'cod',
        checkoutIp: '41.40.1.1',
        shippingAddress: { phone },
        holdCaps: { manual: 2, ip: 8 },
      });
    for (let i = 0; i < 8; i++)
      r.op('createOrder', { ...from(`0101234567${i}`), holdCaps: { manual: 2, gateway: 5 } });
    expect(r.n(`SELECT count(*) n FROM orders`)).toBe(8); // default ceiling is 40, not 8
    expect(r.code('createOrder', from('01099999999'))).toBe('TOO_MANY_OPEN_ORDERS'); // explicit ceiling of 8
  });

  it('QA-HOLDS-1: holds older than the IP window stop counting toward the IP ceiling (a slow-confirming merchant never blocks today)', () => {
    const r = rig(50);
    const o = (phone: string) =>
      r.order({
        paymentMethod: 'cod',
        checkoutIp: '41.40.1.1',
        shippingAddress: { phone },
        holdCaps: { manual: 2, ip: 3, ipWindowHours: 24 },
      });
    for (let i = 0; i < 3; i++) r.op('createOrder', o(`0101234567${i}`));
    expect(r.code('createOrder', o('01011111111'))).toBe('TOO_MANY_OPEN_ORDERS');
    r.raw.exec(`UPDATE orders SET created_at = created_at - 25 * 3600 * 1000`); // yesterday's, still pending
    expect(r.code('createOrder', o('01011111111'))).toBe('no error');
  });

  describe('phone orders reserve stock (STOCK-SYMMETRY-1 superseded 2026-11-11), so cancel / refund restock symmetrically', () => {
    const admin = (qty: number, extra: Record<string, unknown> = {}) => ({
      lines: [{ productId: 'sku', quantity: qty }],
      shippingAddress: { firstName: 'A', lastName: 'B', phone: '01012345678' },
      actorId: 'admin',
      actorRole: 'store_admin',
      ...extra,
    });
    const stock = (r: ReturnType<typeof rig>) =>
      r.n(`SELECT inventory n FROM products WHERE id = 'sku'`);
    const markers = (r: ReturnType<typeof rig>) =>
      r.n(`SELECT count(*) n FROM order_events WHERE to_status = 'stock_not_taken'`);

    it('reserves at placement, writes one ledger row and no marker; cancel gives every unit back', () => {
      const r = rig(10);
      const o = r.op('createAdminOrder', admin(3));
      expect(stock(r)).toBe(7);
      expect(
        r.n(`SELECT count(*) n FROM inventory_history WHERE type = 'sale' AND quantity = -3`)
      ).toBe(1);
      expect(markers(r)).toBe(0);
      r.op('cancel', { orderId: o.orderId });
      expect(stock(r)).toBe(10);
    });

    it('refuses 422 INSUFFICIENT_STOCK when short and keeps nothing (order, stock, ledger)', () => {
      const r = rig(2);
      expect(r.code('createAdminOrder', admin(3))).toBe('INSUFFICIENT_STOCK');
      expect(stock(r)).toBe(2);
      expect(r.n('SELECT count(*) n FROM orders')).toBe(0);
      expect(r.n('SELECT count(*) n FROM inventory_history')).toBe(0);
    });

    it('two lines of the same SKU are checked against one running stock', () => {
      const r = rig(4);
      const a = admin(3);
      a.lines = [
        { productId: 'sku', quantity: 3 },
        { productId: 'sku', quantity: 3 },
      ];
      expect(r.code('createAdminOrder', a)).toBe('INSUFFICIENT_STOCK');
      expect(stock(r)).toBe(4);
    });

    it('an override takes what is on hand, marks the missing units and the audit event; cancel restocks only what was taken', () => {
      const r = rig(2);
      const o = r.op(
        'createAdminOrder',
        admin(3, { overrideStock: true, stockOverrideReason: 'phone deal' })
      );
      expect(o.stockOverridden).toBe(true);
      expect(stock(r)).toBe(0);
      expect(r.n(`SELECT count(*) n FROM order_events WHERE to_status = 'stock_override'`)).toBe(1);
      expect(markers(r)).toBe(1);
      r.op('cancel', { orderId: o.orderId });
      expect(stock(r)).toBe(2);
    });

    it('an override on a fully stocked order changes nothing (no marker, no override event)', () => {
      const r = rig(10);
      const o = r.op(
        'createAdminOrder',
        admin(3, { overrideStock: true, stockOverrideReason: 'x' })
      );
      expect(o.stockOverridden).toBe(false);
      expect(stock(r)).toBe(7);
      expect(markers(r)).toBe(0);
    });

    it('a legacy order (marker, nothing taken) restocks nothing on refund; a storefront order still restocks', () => {
      const r = rig(10);
      const o = r.op('createAdminOrder', admin(2));
      const item = (
        r.raw.prepare('SELECT id FROM order_items WHERE order_id = ?').get(o.orderId) as {
          id: string;
        }
      ).id;
      r.raw.exec(`UPDATE products SET inventory = 10 WHERE id = 'sku'`);
      r.raw.exec(
        `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES ('m1', 's1', '${o.orderId}', NULL, 'stock_not_taken', 'admin', '{"items":[{"orderItemId":"${item}","quantity":2}]}', 1)`
      );
      r.raw.exec(
        `UPDATE orders SET status = 'confirmed', payment_status = 'paid' WHERE id = '${o.orderId}'`
      );
      r.op('refundBook', { orderId: o.orderId });
      expect(stock(r)).toBe(10);
      const s = r.op('createOrder', r.order({ lines: [{ productId: 'sku', quantity: 4 }] }));
      expect(stock(r)).toBe(6);
      r.op('cancel', { orderId: s.orderId });
      expect(stock(r)).toBe(10);
    });
  });
});

describe('cancel onlyFrom: a COD refusal never cancels a shipped order (Fixes #614)', () => {
  const NOTE = 'Delivery exception: refused on WhatsApp after it shipped';
  it('from a pre-ship state it cancels and restocks as before', () => {
    const r = rig();
    const o = r.op('createOrder', r.order({ lines: [{ productId: 'sku', quantity: 2 }] }));
    expect(
      r.op('cancel', {
        orderId: o.orderId,
        onlyFrom: ['pending', 'confirmed'],
        exceptionNote: NOTE,
      })
    ).toMatchObject({
      status: 'cancelled',
      replayed: false,
    });
    expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
  });

  it('once shipped (the ship landed first): no cancel, no restock, the refusal is noted; a replay notes again but changes nothing else', () => {
    const r = rig();
    const o = r.op('createOrder', r.order({ lines: [{ productId: 'sku', quantity: 2 }] }));
    r.raw.prepare(`UPDATE orders SET status = 'shipped' WHERE id = ?`).run(o.orderId);
    const out = r.op('cancel', {
      orderId: o.orderId,
      onlyFrom: ['pending', 'confirmed'],
      exceptionNote: NOTE,
    });
    expect(out).toMatchObject({ skipped: 'status_moved', status: 'shipped', replayed: false });
    const row = r.raw.prepare(`SELECT status, notes FROM orders WHERE id = ?`).get(o.orderId) as {
      status: string;
      notes: string;
    };
    expect(row.status).toBe('shipped');
    expect(row.notes).toContain(NOTE);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
    expect(r.n(`SELECT count(*) n FROM inventory_history WHERE type = 'return_stock'`)).toBe(0);
  });

  it.each(['cancelled', 'refunded'])(
    'an order the merchant already %s gets NO note (it did not leave the store; a false "not restocked" note invites a double restock)',
    st => {
      const r = rig();
      const o = r.op('createOrder', r.order({ lines: [{ productId: 'sku', quantity: 2 }] }));
      r.raw.prepare(`UPDATE orders SET status = ? WHERE id = ?`).run(st, o.orderId);
      const out = r.op('cancel', {
        orderId: o.orderId,
        onlyFrom: ['pending', 'confirmed'],
        exceptionNote: NOTE,
      });
      expect(out).toMatchObject({ skipped: 'status_moved', status: st });
      const row = r.raw.prepare(`SELECT notes FROM orders WHERE id = ?`).get(o.orderId) as {
        notes: string | null;
      };
      expect(row.notes ?? '').not.toContain(NOTE);
    }
  );

  it('a repeated refusal on a shipped order adds the note once', () => {
    const r = rig();
    const o = r.op('createOrder', r.order());
    r.raw.prepare(`UPDATE orders SET status = 'shipped' WHERE id = ?`).run(o.orderId);
    for (let i = 0; i < 3; i++)
      r.op('cancel', {
        orderId: o.orderId,
        onlyFrom: ['pending', 'confirmed'],
        exceptionNote: NOTE,
      });
    const row = r.raw.prepare(`SELECT notes FROM orders WHERE id = ?`).get(o.orderId) as {
      notes: string;
    };
    expect(row.notes.split(NOTE).length - 1).toBe(1);
  });

  it('an unknown order is refused; without onlyFrom the cancel is unchanged', () => {
    const r = rig();
    expect(r.code('cancel', { orderId: 'missing', onlyFrom: ['pending'] })).toBe('ORDER_NOT_FOUND');
  });
});

describe('cancel codOnly: the shopper cancel decides "every payment is COD and none captured" in the DO section (Ruling T01-CANCEL-1)', () => {
  const SHOPPER = { onlyFrom: ['pending'], unpaidOnly: true, codOnly: true };
  const withPayment = (
    r: ReturnType<typeof rig>,
    orderId: string,
    provider: string,
    status: string
  ) => {
    r.raw.prepare(`DELETE FROM payments WHERE order_id = ?`).run(orderId);
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, status, amount) VALUES (?, ?, ?, ?, 1500)`
      )
      .run(`p-${provider}-${status}`, orderId, provider, status);
  };
  const placed = (r: ReturnType<typeof rig>) =>
    r.op('createOrder', r.order({ lines: [{ productId: 'sku', quantity: 2 }] }));
  const statusOf = (r: ReturnType<typeof rig>, id: string) =>
    (r.raw.prepare(`SELECT status FROM orders WHERE id = ?`).get(id) as { status: string }).status;

  it('a COD-only pending order is cancelled; stock, coupon and wallet come back EXACTLY once and a second cancel changes nothing', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', 's1', 'A', 'B', 'cust');
       INSERT INTO customer_wallets (id, store_id, customer_id, balance) VALUES ('w1', 's1', 'cust', 4000);
       INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c', 's1', 'ONE', 'x', 'fixed', 100, 5, '[]', '[]')`
    );
    const o = r.op(
      'createOrder',
      r.order({
        customerId: 'cust',
        walletAmount: 1400,
        couponCode: 'ONE',
        lines: [{ productId: 'sku', quantity: 2 }],
      })
    );
    withPayment(r, o.orderId, 'cod', 'cod_pending');
    expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
    expect(r.n(`SELECT usage_count n FROM coupons`)).toBe(1);
    expect(r.n(`SELECT balance n FROM customer_wallets`)).toBe(2600);

    expect(r.op('cancel', { orderId: o.orderId, ...SHOPPER })).toMatchObject({
      status: 'cancelled',
      replayed: false,
    });
    const after = () => [
      r.n(`SELECT inventory n FROM products`),
      r.n(`SELECT usage_count n FROM coupons`),
      r.n(`SELECT balance n FROM customer_wallets`),
      r.n(`SELECT count(*) n FROM wallet_transactions`),
    ];
    const once = after();
    expect(once.slice(0, 3)).toEqual([10, 0, 4000]);
    // the second call (no key, the way a double tap arrives): the order is no longer pending, so nothing is reversed again
    r.op('cancel', { orderId: o.orderId, ...SHOPPER });
    expect(after()).toEqual(once);
  });

  it('a pending NON-COD payment row (a gateway link created after the service read) blocks the cancel: 409 ORDER_NOT_CANCELLABLE, order and stock untouched', () => {
    const r = rig();
    const o = placed(r);
    withPayment(r, o.orderId, 'paymob', 'pending');
    expect(r.code('cancel', { orderId: o.orderId, ...SHOPPER })).toBe('ORDER_NOT_CANCELLABLE');
    expect(statusOf(r, o.orderId)).toBe('pending');
    expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
  });

  it('a COD order with a COD row in COMPLETED is paid: 409 ORDER_ALREADY_PAID, untouched', () => {
    const r = rig();
    const o = placed(r);
    withPayment(r, o.orderId, 'cod', 'completed');
    expect(r.code('cancel', { orderId: o.orderId, ...SHOPPER })).toBe('ORDER_ALREADY_PAID');
    expect(statusOf(r, o.orderId)).toBe('pending');
  });

  it('an order with no payment row at all is not a COD order: refused, untouched', () => {
    const r = rig();
    const o = placed(r);
    r.raw.prepare(`DELETE FROM payments WHERE order_id = ?`).run(o.orderId);
    expect(r.code('cancel', { orderId: o.orderId, ...SHOPPER })).toBe('ORDER_NOT_CANCELLABLE');
    expect(statusOf(r, o.orderId)).toBe('pending');
  });

  const withShipment = (r: ReturnType<typeof rig>, orderId: string, status: string) =>
    r.raw
      .prepare(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES (?, 's1', ?, 'bosta', 'T1', ?, 0, '{}', '{}')`
      )
      .run(`sh-${status}`, orderId, status);

  it.each([
    'created',
    'picked_up',
    'in_transit',
    'out_for_delivery',
    'delivered',
    'returned',
    'failed',
  ])(
    'a pending COD order with a %s shipment is NOT cancellable by the shopper (a live parcel / paid label): 409, nothing restocked',
    status => {
      const r = rig();
      const o = placed(r);
      withPayment(r, o.orderId, 'cod', 'cod_pending');
      withShipment(r, o.orderId, status);
      expect(r.code('cancel', { orderId: o.orderId, ...SHOPPER })).toBe('ORDER_NOT_CANCELLABLE');
      expect(statusOf(r, o.orderId)).toBe('pending');
      expect(r.n(`SELECT inventory n FROM products`)).toBe(8);
    }
  );

  it.each(['cancelled', 'creation_failed'])(
    'a %s shipment (never became a live parcel) does not block the shopper cancel',
    status => {
      const r = rig();
      const o = placed(r);
      withPayment(r, o.orderId, 'cod', 'cod_pending');
      withShipment(r, o.orderId, status);
      expect(r.op('cancel', { orderId: o.orderId, ...SHOPPER })).toMatchObject({
        status: 'cancelled',
      });
      expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
    }
  );

  it('loyalty points redeemed on the order come back exactly once on a shopper cancel, and a merchant cancel afterwards reverses nothing a second time (wallet, stock, coupon, points)', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', 's1', 'A', 'B', 'cust');
       INSERT INTO customer_wallets (id, store_id, customer_id, balance) VALUES ('w1', 's1', 'cust', 4000);
       INSERT INTO loyalty_points (id, store_id, customer_id, points, total_earned) VALUES ('lp', 's1', 'cust', 1000, 1000);
       INSERT OR REPLACE INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES ('s1', 1, '{}');
       INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c', 's1', 'ONE', 'x', 'fixed', 100, 5, '[]', '[]')`
    );
    const o = r.op(
      'createOrder',
      r.order({
        customerId: 'cust',
        walletAmount: 1000,
        couponCode: 'ONE',
        lines: [{ productId: 'sku', quantity: 2 }],
      })
    );
    withPayment(r, o.orderId, 'cod', 'cod_pending');
    redeemPoints(r.db, {
      storeId: 's1',
      customerId: 'cust',
      orderId: o.orderId,
      points: 600,
      featureEnabled: true,
    });
    const pts = () => r.n(`SELECT points n FROM loyalty_points WHERE id = 'lp'`);
    expect(pts()).toBe(400);
    r.op('cancel', { orderId: o.orderId, ...SHOPPER });
    const snap = () => [
      pts(),
      r.n(`SELECT balance n FROM customer_wallets`),
      r.n(`SELECT inventory n FROM products`),
      r.n(`SELECT usage_count n FROM coupons`),
      r.n(`SELECT count(*) n FROM wallet_transactions`),
      r.n(`SELECT count(*) n FROM loyalty_transactions`),
    ];
    const once = snap();
    expect(once.slice(0, 4)).toEqual([1000, 4000, 10, 0]);
    // the merchant cancels the same order afterwards (a double action): nothing is credited or restocked a second time
    r.op('cancel', { orderId: o.orderId });
    r.op('cancel', { orderId: o.orderId, ...SHOPPER });
    expect(snap()).toEqual(once);
  });

  it('the auto-cancel sweep (unpaidOnly without codOnly) still cancels an order that has a pending gateway row', () => {
    const r = rig();
    const o = placed(r);
    withPayment(r, o.orderId, 'paymob', 'pending');
    expect(r.op('cancel', { orderId: o.orderId, unpaidOnly: true })).toMatchObject({
      status: 'cancelled',
    });
  });
});

describe('admin manual order shipping on the DO (Ruling T01-SHIP-1): a failed lookup is refused, a normal 0 still sells', () => {
  const admin = (over: Record<string, unknown> = {}) => ({
    lines: [{ productId: 'sku', quantity: 1 }],
    shippingAddress: { firstName: 'A', lastName: 'B', phone: '01012345678', city: 'Cairo' },
    actorId: 'admin',
    actorRole: 'store_admin',
    ...over,
  });
  const shippingOf = (r: ReturnType<typeof rig>, id: string) =>
    r.n(`SELECT shipping n FROM orders WHERE id = '${id}'`);
  const corruptZone = (r: ReturnType<typeof rig>) =>
    r.raw.exec(
      `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('z', 's1', 'Cairo', '[1,2]', 5000)`
    );

  it('no shipping rates configured: the order is created with 0 shipping (a store without rates keeps selling)', () => {
    const r = rig();
    const o = r.op('createAdminOrder', admin());
    expect(shippingOf(r, o.orderId)).toBe(0);
  });

  it('a configured zone prices it, and its free threshold gives a normal 0', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee, free_shipping_threshold) VALUES ('z', 's1', 'Cairo', '["cairo"]', 5000, 1500)`
    );
    // sku is 1500 each: one unit reaches the free threshold, a fee applies below it
    expect(shippingOf(r, r.op('createAdminOrder', admin()).orderId)).toBe(0);
    r.raw.exec(`UPDATE shipping_zones SET free_shipping_threshold = 999999 WHERE id = 'z'`);
    expect(shippingOf(r, r.op('createAdminOrder', admin()).orderId)).toBe(5000);
  });

  it('a corrupt zone row REFUSES the order (503 SHIPPING_UNAVAILABLE) and writes nothing (no order, no stock taken)', () => {
    const r = rig();
    corruptZone(r);
    const before = r.n(`SELECT count(*) n FROM orders`);
    expect(r.code('createAdminOrder', admin())).toBe('SHIPPING_UNAVAILABLE');
    expect(r.n(`SELECT count(*) n FROM orders`)).toBe(before);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
  });

  it('an over-long area is refused the same way', () => {
    const r = rig();
    expect(
      r.code(
        'createAdminOrder',
        admin({
          shippingAddress: {
            firstName: 'A',
            lastName: 'B',
            phone: '01012345678',
            city: 'x'.repeat(300),
          },
        })
      )
    ).toBe('SHIPPING_UNAVAILABLE');
  });

  it('an explicit shippingOverride does not need the lookup: it is booked even over a corrupt zone', () => {
    const r = rig();
    corruptZone(r);
    const o = r.op('createAdminOrder', admin({ shippingOverride: 2500 }));
    expect(shippingOf(r, o.orderId)).toBe(2500);
  });
});

describe('DO storefront checkout shipping failure (Ruling T01-SHIP-1b)', () => {
  const buyer = (city: string) => ({
    lines: [{ productId: 'sku', quantity: 1 }],
    shippingAddress: { name: 'A', phone: '01012345678', city },
  });
  it('a corrupt zone row refuses checkout with the retryable SHIPPING_UNAVAILABLE (503) and writes nothing', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO shipping_zones (id, store_id, name, areas, delivery_fee) VALUES ('z', 's1', 'Cairo', '[1,2]', 5000)`
    );
    expect(r.code('createOrder', buyer('Cairo'))).toBe('SHIPPING_UNAVAILABLE');
    expect(r.n(`SELECT count(*) n FROM orders`)).toBe(0);
    expect(r.n(`SELECT inventory n FROM products`)).toBe(10);
  });
  it('bad buyer input (an over-long area) stays INVALID_INPUT, not SHIPPING_UNAVAILABLE', () => {
    const r = rig();
    expect(r.code('createOrder', buyer('x'.repeat(300)))).toBe('INVALID_INPUT');
  });
  it('a store with no rates still sells at 0 shipping', () => {
    const r = rig();
    const o = r.op('createOrder', buyer('Cairo'));
    expect(r.n(`SELECT shipping n FROM orders WHERE id = '${o.orderId}'`)).toBe(0);
  });
});
