// @runtime: workers
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// M11 (register row 1083): the server-side half of tests/integration/gold-checkout.test.ts on workerd. Checkout re-prices a gold line on the
// SERVER from the CURRENT rate: a shopper quote that is older than the live rate is PRICE_CHANGED and writes nothing, the client never
// sets a price, a rate past its max age refuses only the gold line (GOLD_RATE_STALE), a corrupted stored price is GOLD_PRICE_DRIFT and
// is never charged, the order line carries the gold snapshot, and gold changes only the first step of the totals.
// Spec: 21 k, 3.25 g, making 150.00/g. At 576 323/g the unit price is 1 921 800 piastres; at 580 000/g it is 1 933 800.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const val = (a: Answer) => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<any>(a.json);
};
const num = (stub: Stub, sql: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql).one().n as number);
const GOLD = {
  pricingMode: 'gold_rate',
  karat: 21,
  weightMg: 3250,
  makingChargeType: 'per_gram',
  makingChargeValue: 15_000,
  marginBps: 0,
};
const AT_576 = 1_921_800;
const AT_580 = 1_933_800;
const setRate = async (stub: Stub, store: string, ratePerGram: number) =>
  val(
    await op(stub, store, 'goldApplyRates', {
      input: { rates: [{ karat: 21, ratePerGram }], confirm: true },
      userId: 'u1',
    })
  );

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
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, gold_karat, gold_weight_mg, making_charge_type, making_charge_value, gold_margin_bps)
       VALUES ('g1', ?, 'Ring', 'ring', 1, 50, 'active', 21, 3250, 'per_gram', 15000, 0)`,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('f1', ?, 'Chain', 'chain', ?, 50, 'active')`,
      store,
      AT_576
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('twin', ?, 'Twin', 'twin', ?, 50, 'active')`,
      store,
      AT_576
    );
    s.storage.sql.exec(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('c1', ?, 'G10', 'ten', 'percentage', 10, '[]', '[]')`,
      store
    );
  });
  await setRate(stub, store, 576_323);
  val(await op(stub, store, 'goldSetProductPricing', { productId: 'g1', product: GOLD }));
  return stub;
}
const place = (stub: Stub, store: string, lines: object[], over: object = {}) =>
  op(stub, store, 'createOrder', {
    lines,
    shippingAddress: { name: 'A' },
    paymentMethod: 'paymob', // gold is prepaid online (Ruling SHARIA-GOLD-1); the COD refusal has its own case below
    goldRequireQuote: false,
    ...over,
  });
const result = (a: Answer) => (a.ok ? 'ok' : a.code);
const orders = (stub: Stub) => num(stub, `SELECT count(*) AS n FROM orders`);
const stockOf = (stub: Stub, id: string) =>
  num(stub, `SELECT inventory AS n FROM products WHERE id = '${id}'`);

describe('gold checkout on the StoreDO', () => {
  it('the server prices the line from the current rate and the client cannot set the price; the line carries a gold snapshot and a fixed line has none', async () => {
    const store = 'gco-price';
    const stub = await seed(store);
    expect(await num(stub, `SELECT price AS n FROM products WHERE id = 'g1'`)).toBe(AT_576);
    const a = await place(stub, store, [
      { productId: 'g1', quantity: 2, price: 1, unitPrice: 1, quotedUnitPrice: AT_576 },
    ]);
    expect(result(a)).toBe('ok');
    expect(await num(stub, `SELECT price AS n FROM order_items WHERE product_id = 'g1'`)).toBe(
      AT_576
    );
    const snap = JSON.parse(
      await runInDurableObject(
        stub,
        (_i, s) =>
          s.storage.sql
            .exec(`SELECT gold_snapshot AS j FROM order_items WHERE product_id = 'g1'`)
            .one().j as string
      )
    );
    expect(snap).toMatchObject({
      v: 1,
      karat: 21,
      weightMg: 3250,
      ratePerGram: 576_323,
      makingChargeType: 'per_gram',
      makingChargeValue: 15_000,
      marginBps: 0,
      roundingStep: 100,
      unitPrice: AT_576,
    });
    expect(typeof snap.rateId).toBe('string');
    await place(stub, store, [{ productId: 'f1', quantity: 1 }]);
    expect(
      await num(
        stub,
        `SELECT count(*) AS n FROM order_items WHERE product_id = 'f1' AND gold_snapshot IS NULL`
      )
    ).toBe(1);
  });

  it('a shopper quote older than the live rate is PRICE_CHANGED with both prices and nothing is written; the new quote goes through at the new price', async () => {
    const store = 'gco-moved';
    const stub = await seed(store);
    await setRate(stub, store, 580_000);
    const before = { stock: await stockOf(stub, 'g1'), orders: await orders(stub) };
    const refused = await place(
      stub,
      store,
      [{ productId: 'g1', quantity: 1, quotedUnitPrice: AT_576 }],
      { goldRequireQuote: true }
    );
    expect(refused.ok ? 'ok' : refused.code).toBe('PRICE_CHANGED');
    expect(await orders(stub)).toBe(before.orders);
    expect(await stockOf(stub, 'g1')).toBe(before.stock);
    const ok = await place(
      stub,
      store,
      [{ productId: 'g1', quantity: 1, quotedUnitPrice: AT_580 }],
      { goldRequireQuote: true }
    );
    expect(result(ok)).toBe('ok');
    expect(await num(stub, `SELECT price AS n FROM order_items WHERE product_id = 'g1'`)).toBe(
      AT_580
    );
  });

  it('a rate past its max age refuses the gold line (GOLD_RATE_STALE) but a fixed-price cart still orders; one minute inside the limit sells', async () => {
    const store = 'gco-stale';
    const stub = await seed(store);
    const backdate = (minutes: number) =>
      runInDurableObject(stub, (_i, s) => {
        s.storage.sql.exec(
          `UPDATE gold_rates_current SET applied_at = ? WHERE karat = 21`,
          Date.now() - minutes * 60_000
        );
      });
    await backdate(1561); // past the 26 h default max age
    const stale = await place(stub, store, [{ productId: 'g1', quantity: 1 }]);
    expect(stale.ok ? 'ok' : stale.code).toBe('GOLD_RATE_STALE');
    expect(result(await place(stub, store, [{ productId: 'f1', quantity: 1 }]))).toBe('ok');
    await backdate(1559);
    expect(result(await place(stub, store, [{ productId: 'g1', quantity: 1 }]))).toBe('ok');
  });

  it('cash on delivery is refused for a gold cart (GOLD_PREPAID_ONLY) and writes nothing; a fixed-price cart may pay cash', async () => {
    const store = 'gco-cod';
    const stub = await seed(store);
    const cod = (productId: string) =>
      place(stub, store, [{ productId, quantity: 1 }], { paymentMethod: 'cod' });
    expect(result(await cod('g1'))).toBe('GOLD_PREPAID_ONLY');
    expect(await orders(stub)).toBe(0);
    expect(await stockOf(stub, 'g1')).toBe(50);
    expect(result(await cod('f1'))).toBe('ok');
  });

  it('a corrupted stored price is GOLD_PRICE_DRIFT and never charged; the repricer heals it and the same cart orders', async () => {
    const store = 'gco-drift';
    const stub = await seed(store);
    // the price guard trigger refuses a plain write, so the corruption raises the repricer's own flag, exactly as the Postgres case did
    await runInDurableObject(stub, (_i, s) => {
      const flag = (value: number) =>
        s.storage.sql.exec(
          `INSERT INTO do_flags (name, value) VALUES ('gold_reprice', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
          value
        );
      flag(1);
      s.storage.sql.exec(`UPDATE products SET price = price + 100 WHERE id = 'g1'`);
      flag(0);
    });
    const drift = await place(stub, store, [{ productId: 'g1', quantity: 1 }]);
    expect(drift.ok ? 'ok' : drift.code).toBe('GOLD_PRICE_DRIFT');
    expect(await orders(stub)).toBe(0);
    await setRate(stub, store, 576_323); // the repricer rewrites the row from the rate
    expect(result(await place(stub, store, [{ productId: 'g1', quantity: 1 }]))).toBe('ok');
    expect(await num(stub, `SELECT price AS n FROM order_items WHERE product_id = 'g1'`)).toBe(
      AT_576
    );
  });

  it('gold changes only the first step: a gold line and a fixed line of the same unit price give identical totals under a coupon', async () => {
    const store = 'gco-order-of-ops';
    const stub = await seed(store);
    const g = val(
      await place(stub, store, [{ productId: 'g1', quantity: 2 }], { couponCode: 'G10' })
    );
    const t = val(
      await place(stub, store, [{ productId: 'twin', quantity: 2 }], { couponCode: 'G10' })
    );
    for (const k of ['subtotal', 'discount', 'couponDiscount', 'shipping', 'tax', 'total'])
      expect(g[k], k).toBe(t[k]);
    expect(g.subtotal).toBe(AT_576 * 2);
    expect(g.couponDiscount).toBeGreaterThan(0);
  });
});
