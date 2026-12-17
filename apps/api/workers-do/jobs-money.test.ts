import { beforeAll, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { ensurePlatformIndex } from './platform-index';

// Ruling CF-JOBS-4: the job operations on real workerd. A job delivered twice (an at-least-once queue, an alarm re-fire, a
// cron tick that overlaps) runs ONCE: the abandonment stamp lands once, a cancel-if-unpaid restocks once, and a payment that
// landed first beats the auto-cancel sweep.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
beforeAll(ensurePlatformIndex);
/** the gateway reference of the store the current test set up */
let currentRef = 'tx-1';
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (
  stub: ReturnType<typeof stubFor>,
  store: string,
  name: string,
  args: object,
  key?: string
) => (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
const val = (a: Answer) => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<any>(a.json);
};
const num = (stub: ReturnType<typeof stubFor>, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);
const codes = (a: Answer[]) =>
  a.reduce<Record<string, number>>((m, x) => {
    const k = x.ok ? 'ok' : x.code;
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {});

const COA: Array<[string, string]> = [
  ['1000', 'asset'],
  ['1200', 'asset'],
  ['2100', 'liability'],
  ['2150', 'liability'],
  ['4000', 'revenue'],
  ['4010', 'revenue'],
  ['5000', 'expense'],
];
/** A store with one order of 3 x 1000 (cost 400) and a paymob payment, ready for a webhook. */
async function seed(store: string) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Widget', 'widget', 1000, 20, 'active', 400)`,
      store
    );
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
      store
    );
    for (const [code, type] of COA)
      s.storage.sql.exec(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
        `a${code}`,
        store,
        code,
        code,
        type
      );
  });
  const o = val(
    await op(stub, store, 'createOrder', {
      lines: [{ productId: 'p1', quantity: 3 }],
      shippingAddress: { phone: '01000000001' },
    })
  );
  const p = val(
    await op(stub, store, 'paymentCreate', {
      orderId: o.orderId,
      provider: 'paymob',
      amount: o.total,
      // unique per store: the D1 entity index is shared by every store of this file and refuses a reused reference
      transactionId: (currentRef = `tx-${store}`),
    })
  );
  return { stub, o, p };
}
const hook = (eventId: string) => ({
  input: {
    provider: 'paymob',
    eventId,
    providerRef: currentRef,
    kind: 'payment',
    status: 'completed',
    amount: 3000,
    currency: 'EGP',
  },
});

describe('StoreDO.moneyOp job operations', () => {
  it('the abandonment stamp fired 20 times concurrently stamps once', async () => {
    const { stub, o } = await seed('job-abandon');
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        op(stub, 'job-abandon', 'abandonStamp', { orderId: o.orderId })
      )
    );
    expect(codes(answers)).toEqual({ ok: 20 });
    expect(answers.filter(a => val(a).stamped)).toHaveLength(1);
    expect(
      await num(
        stub,
        `SELECT count(*) AS n FROM orders WHERE payment_gateway_abandoned_at IS NOT NULL`
      )
    ).toBe(1);
  });

  it('the auto-cancel fired 20 times concurrently cancels once and restores the stock once', async () => {
    const { stub, o } = await seed('job-cancel');
    const before = await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`);
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        op(stub, 'job-cancel', 'cancel', { orderId: o.orderId, unpaidOnly: true })
      )
    );
    expect(codes(answers)).toEqual({ ok: 20 });
    expect(answers.filter(a => !val(a).replayed)).toHaveLength(1);
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE status = 'cancelled'`)).toBe(1);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`)).toBe(before + 3);
  });

  it('a payment that lands first beats the auto-cancel: the order stays, nothing is restocked', async () => {
    const { stub, o } = await seed('job-paid');
    await op(stub, 'job-paid', 'paymentWebhook', hook('evt-1'));
    const before = await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`);
    const a = await op(stub, 'job-paid', 'cancel', { orderId: o.orderId, unpaidOnly: true });
    expect(a.ok ? 'ok' : a.code).toBe('ORDER_ALREADY_PAID');
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE status = 'cancelled'`)).toBe(0);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`)).toBe(before);
  });

  it('found-money 3393: an order switched to cash since the sweep read it is not auto-cancelled', async () => {
    const { stub, o } = await seed('job-cash');
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at)
         VALUES ('cod1', ?, 'cod', 'cod', 'pending', 3000, 'EGP', 1, 1)`,
        o.orderId
      );
    });
    const a = await op(stub, 'job-cash', 'cancel', {
      orderId: o.orderId,
      unpaidOnly: true,
      unlessCod: true,
    });
    expect(a.ok ? 'ok' : a.code).toBe('ORDER_SWITCHED_TO_CASH');
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE status = 'cancelled'`)).toBe(0);
  });

  it('a short capture that landed since the sweep read its list holds the order: the auto-cancel refuses it', async () => {
    const { stub, o } = await seed('job-held');
    const short = await op(stub, 'job-held', 'paymentWebhook', {
      input: { ...hook('evt-short').input, amount: 1000 },
    });
    expect(val(short).outcome).toBe('held');
    const before = await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`);
    const a = await op(stub, 'job-held', 'cancel', {
      orderId: o.orderId,
      unpaidOnly: true,
      unlessCod: true,
      unlessHeld: true,
    });
    expect(a.ok ? 'ok' : a.code).toBe('ORDER_PAYMENT_HELD');
    expect(await num(stub, `SELECT count(*) AS n FROM orders WHERE status = 'cancelled'`)).toBe(0);
    expect(await num(stub, `SELECT inventory AS n FROM products WHERE id = 'p1'`)).toBe(before);
  });

  it('the trial balance after a sale balances, and a refused op writes nothing', async () => {
    const { stub, o } = await seed('job-tb');
    await op(stub, 'job-tb', 'paymentWebhook', hook('evt-1'));
    await op(stub, 'job-tb', 'journalSale', { orderId: o.orderId });
    const tb = val(await op(stub, 'job-tb', 'trialBalance', {}));
    expect(tb.debit).toBeGreaterThan(0);
    expect(tb.debit).toBe(tb.credit);
    const bad = await op(stub, 'job-tb', 'paymentEventRecord', {
      paymentId: 'nope',
      orderId: o.orderId,
      eventType: 'reconciliation',
    });
    expect(bad.ok ? 'ok' : bad.code).toBe('PAYMENT_NOT_FOUND');
  });

  it('every fan-out claim fired 20 times concurrently is taken once (order-created, status, cancel notice, reversal stamp)', async () => {
    const { stub, o } = await seed('job-claims');
    const fire = async (name: string, args: object) =>
      Promise.all(Array.from({ length: 20 }, () => op(stub, 'job-claims', name, args)));
    const taken = (answers: Answer[], key: string) =>
      answers.filter(a => a.ok && (val(a) as Record<string, unknown>)[key] === true).length;
    expect(taken(await fire('orderNotifyClaim', { orderId: o.orderId }), 'claimed')).toBe(1);
    expect(
      taken(await fire('markerClaim', { orderId: o.orderId, marker: 'cancel_notified' }), 'claimed')
    ).toBe(1);
    expect(taken(await fire('reversalClaim', { orderId: o.orderId }), 'claimed')).toBe(1);
    await runInDurableObject(stub, (_i, st) =>
      st.storage.sql.exec(
        "UPDATE orders SET status_fanout_requested_status = 'pending', status_fanout_requested_at = 5"
      )
    );
    expect(
      taken(await fire('statusFanoutClaim', { orderId: o.orderId, status: 'pending' }), 'claimed')
    ).toBe(1);
    expect(
      taken(
        await fire('statusFanoutComplete', { orderId: o.orderId, status: 'pending' }),
        'completed'
      )
    ).toBe(1);
    expect(
      await num(stub, `SELECT count(*) AS n FROM order_events WHERE to_status = 'cancel_notified'`)
    ).toBe(1);
  });

  it('the refund notification: 20 concurrent claims hand the channels to exactly one caller', async () => {
    const { stub, o } = await seed('job-refund-notify');
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        op(stub, 'job-refund-notify', 'refundNotifyClaim', { orderId: o.orderId })
      )
    );
    const winners = answers.filter(a => a.ok && (val(a).channels as string[]).length === 3);
    expect(winners).toHaveLength(1);
    expect(answers.filter(a => a.ok && (val(a).channels as string[]).length === 0)).toHaveLength(
      19
    );
  });

  it('an affiliate commission claimed 20 times concurrently pays once and the reversal gives it back once', async () => {
    const { stub, o } = await seed('job-affiliate');
    await runInDurableObject(stub, (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO affiliates (id, store_id, name, email, referral_code, status) VALUES ('af1', 'job-affiliate', 'Aff', 'a@example.test', 'CODE', 'active')`
      );
      st.storage.sql.exec(
        `INSERT INTO affiliate_referrals (id, store_id, affiliate_id, order_id, referral_code, status, cookie_expires_at) VALUES ('rf1', 'job-affiliate', 'af1', ?, 'CODE', 'converted', 9999999999999)`,
        o.orderId
      );
    });
    const pay = await Promise.all(
      Array.from({ length: 20 }, () =>
        // an older Worker also sends `commissionAmount`: the DO ignores it and computes its own (AFFILIATE-BASE-1)
        op(stub, 'job-affiliate', 'affiliateCommission', {
          referralId: 'rf1',
          rate: 10,
          commissionAmount: 999999,
        })
      )
    );
    expect(pay.filter(a => a.ok && val(a).claimed)).toHaveLength(1);
    const expected = Math.round(
      (await num(stub, `SELECT subtotal - discount AS n FROM orders`)) / 10
    );
    expect(expected).toBeGreaterThan(0);
    expect(await num(stub, `SELECT total_earned AS n FROM affiliates`)).toBe(expected);
    await Promise.all(
      Array.from({ length: 20 }, () =>
        op(stub, 'job-affiliate', 'affiliateReverse', { orderId: o.orderId })
      )
    );
    expect(await num(stub, `SELECT total_earned AS n FROM affiliates`)).toBe(0);
    expect(await num(stub, `SELECT count(*) AS n FROM affiliate_events`)).toBe(2);
  });

  it('the reorder upsert fired 20 times concurrently leaves one open suggestion per unit', async () => {
    const { stub } = await seed('job-reorder');
    const item = {
      productId: 'p1',
      variantId: null,
      suggestedQty: 5,
      velocity7d: 1,
      velocity28d: 1,
      onHand: 0,
      onOrder: 0,
      openBacklog: 0,
      urgencyDays: 1,
      supplierId: null,
      reasoningEn: 'x',
      reasoningAr: null,
    };
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        op(stub, 'job-reorder', 'reorderUpsert', { scannedAtMs: 1000 + i, items: [item] })
      )
    );
    expect(
      await num(stub, `SELECT count(*) AS n FROM reorder_suggestions WHERE status = 'open'`)
    ).toBe(1);
  });

  it('the warehouse reconcile sweep fired 20 times concurrently leaves the shadow equal to the aggregate', async () => {
    const { stub } = await seed('job-warehouse');
    await runInDurableObject(stub, (_i, st) => {
      st.storage.sql.exec(
        `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w1', 'job-warehouse', 'Main', 'MAIN', 1)`
      );
    });
    const stockOp = (name: string, args: object) =>
      stub.stockOp('job-warehouse', name, encodeRpc(args)) as Promise<Answer>;
    await stockOp('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 10 });
    await runInDurableObject(stub, (_i, st) =>
      st.storage.sql.exec(`UPDATE products SET inventory = 7`)
    );
    const r = await Promise.all(
      Array.from({ length: 20 }, () => stockOp('reconcileWarehouseAll', {}))
    );
    expect(r.filter(a => a.ok && val(a).skusReconciled === 1)).toHaveLength(1);
    expect(await num(stub, `SELECT COALESCE(SUM(quantity),0) AS n FROM warehouse_stock`)).toBe(7);
  });
});
