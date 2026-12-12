// Returns the matrix does not hold (real StoreDO on workerd, orders placed by the real operations): points together with a coupon on
// some products, a bundle beside a coupon, an order placed by staff, and an order from before line discounts were recorded.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Row = Record<string, any>;
const address = { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' };

async function shop() {
  const store = `rx-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object): Promise<Row> => {
    const a = (await stub.moneyOp(store, name, encodeRpc(args))) as
      | { ok: true; json: string }
      | { ok: false; code: string };
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES (?, 1, '{}')`,
    store
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o1')`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm', ?, 'A', 'B', 'cust')`,
    store
  );
  for (const [id, price] of [
    ['p1', 5003],
    ['p2', 7001],
    ['p3', 3337],
  ])
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, ?, 50, 'active')`,
      id,
      store,
      id,
      id,
      price
    );
  await q(
    `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('c', ?, 'C', 'C', 'fixed', 2000, '["p1"]', '[]')`,
    store
  );
  const deliver = (orderId: string) =>
    q(
      `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
      Date.now() - 1000,
      orderId
    );
  /** one cash return; gives what the screen said and what was recorded, which must be the same */
  const giveBack = async (orderId: string, what: object) => {
    const { returnId } = await op('returnCreate', {
      orderId,
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      ...what,
    });
    for (const status of ['approved', 'received'])
      await op('returnStatus', { returnId, status, userId: 'u' });
    const said = (await op('analyticsReturnMoney', { returnIds: [returnId] })).returns[returnId];
    const args = { returnId, refundMethod: 'cash', walletFeature: false };
    await op('returnClaim', args);
    const done = await op('returnFinish', { ...args, userId: 'u' });
    expect(said.outside + said.wallet).toBe(done.refundAmount);
    return { returnId, amount: done.refundAmount as number };
  };
  const lineItems = async (orderId: string) =>
    (await q('SELECT * FROM order_items WHERE order_id = ?', orderId)).map(i => ({
      row: i,
      ask: {
        orderItemId: i.id,
        productId: i.product_id,
        productName: i.product_name,
        quantity: i.quantity,
      },
    }));
  return { store, op, q, deliver, giveBack, lineItems };
}

// VAT 14% on top; one p1, one p2, two p3 at 2503. The figures are worked out by hand from what the customer paid for each line after
// its own discount: price less discount, plus that line's part of the VAT on the goods.
describe('VAT on top of the price and a discount that does not cover every line', () => {
  const cases = [
    {
      name: 'coupon 1999 on p1', // 1334 + 187, 7001 + 980, 5006 + 701 (VAT 1868 on 13341)
      p: [3333, 7001],
      coupon: 1999,
      scope: '["p1"]',
      back: [1521, 7981, 5707],
    },
    {
      name: 'p1 free by its coupon', // 0, 7001 + 980, 5006 + 701 (VAT 1681 on 12007)
      p: [3333, 7001],
      coupon: 3333,
      scope: '["p1"]',
      back: [0, 7981, 5707],
    },
    {
      name: 'p3 at a tier price, which never gets the coupon', // 2800 + 392, 5600 + 784, 5006 + 701 (VAT 1877 on 13406)
      p: [3500, 7000],
      coupon: 2100,
      scope: '[]',
      tier: true,
      back: [3192, 6384, 5707],
    },
  ];
  for (const c of cases)
    for (const sequence of [[0, 1, 2], [2, 1, 0], null])
      it(`${c.name}, ${sequence ? `line by line ${sequence.join()}` : 'all at once'}`, async () => {
        const s = await shop();
        await s.q(
          `UPDATE store_config SET accounting_enabled = 1, tax_enabled = 1, tax_included_in_price = 0`
        );
        await s.q(
          `INSERT INTO tax_rates (id, store_id, name, rate) VALUES ('t', ?, 'VAT', 1400)`,
          s.store
        );
        await s.q(
          `INSERT INTO store_tax_profiles (id, store_id, status, tax_registration_number, legal_name) VALUES ('tp', ?, 'verified', '123456789', 'Shop')`,
          s.store
        );
        for (const [i, price] of [...c.p, c.tier ? 3000 : 2503].entries())
          await s.q(`UPDATE products SET price = ? WHERE id = ?`, price, `p${i + 1}`);
        await s.q(`UPDATE coupons SET value = ?, scope_product_ids = ?`, c.coupon, c.scope);
        if (c.tier)
          await s.q(
            `INSERT INTO product_price_tiers (id, store_id, product_id, min_qty, price_minor) VALUES ('t', ?, 'p3', 2, 2503)`,
            s.store
          );
        const { orderId } = await s.op('createOrder', {
          lines: ['p1', 'p2', 'p3'].map((productId, i) => ({ productId, quantity: i < 2 ? 1 : 2 })),
          wholesaleEntitled: c.tier,
          customerId: 'cust',
          couponCode: 'C',
          paymentMethod: 'cod',
          shippingAddress: address,
        });
        await s.deliver(orderId);
        const lines = await s.lineItems(orderId);
        const ask = (p: string) => lines.find(l => l.row.product_id === p)!.ask;
        const all = c.back.reduce((a, b) => a + b, 0);
        const order = (await s.q('SELECT total FROM orders WHERE id = ?', orderId))[0];
        expect(order.total).toBe(all); // no shipping: the goods with their VAT are the whole order
        if (!sequence) {
          const items = ['p1', 'p2', 'p3'].map(ask);
          expect((await s.giveBack(orderId, { items })).amount).toBe(all);
          return;
        }
        const back: number[] = [];
        for (const i of sequence)
          back[i] = (await s.giveBack(orderId, { items: [ask(`p${i + 1}`)] })).amount;
        expect(back).toEqual(c.back);
      });
});

describe('returns outside the matrix', () => {
  it('points and a coupon on one product: that line carries the coupon, the points are shared, the sum is what was paid', async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO loyalty_points (id, store_id, customer_id, points) VALUES ('l', ?, 'cust', 5000)`,
      s.store
    );
    const { orderId } = await s.op('createOrder', {
      lines: ['p1', 'p2', 'p3'].map(productId => ({ productId, quantity: 1 })),
      customerId: 'cust',
      couponCode: 'C',
      pointsToRedeem: 500,
      loyaltyFeatureEnabled: true,
      paymentMethod: 'cod',
      shippingAddress: address,
    });
    await s.deliver(orderId);
    const order = (await s.q('SELECT * FROM orders WHERE id = ?', orderId))[0];
    const points = order.discount - 2000;
    expect(points).toBeGreaterThan(0);
    const net = 15341 - 2000;
    let sum = 0;
    for (const { row, ask } of await s.lineItems(orderId)) {
      const left = row.total - (row.product_id === 'p1' ? 2000 : 0);
      const { amount } = await s.giveBack(orderId, { items: [ask] });
      expect(Math.abs(amount - (left - (points * left) / net)), row.product_id).toBeLessThan(2);
      sum += amount;
    }
    expect(sum).toBe(15341 - order.discount);
  });

  it('a bundle beside a product with a coupon: the box comes back at its own price', async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO bundles (id, store_id, name, slug, pricing_type, pricing_value) VALUES ('b', ?, 'B', 'b', 'fixed_price', 9001)`,
      s.store
    );
    await s.q(
      `INSERT INTO bundle_items (id, bundle_id, product_id, quantity) VALUES ('b2', 'b', 'p2', 1), ('b3', 'b', 'p3', 1)`
    );
    await s.q(`UPDATE coupons SET scope_product_ids = '[]'`);
    const { orderId } = await s.op('createOrder', {
      lines: [{ productId: 'p1', quantity: 1 }],
      bundles: [{ bundleId: 'b', quantity: 1 }],
      customerId: 'cust',
      couponCode: 'C',
      paymentMethod: 'cod',
      shippingAddress: address,
    });
    await s.deliver(orderId);
    const lines = await s.lineItems(orderId);
    const box = lines.find(l => l.row.bundle_group_id)!.row.bundle_group_id;
    expect((await s.giveBack(orderId, { bundleGroupIds: [box] })).amount).toBe(9001);
    const p1 = lines.find(l => l.row.product_id === 'p1')!;
    expect((await s.giveBack(orderId, { items: [p1.ask] })).amount).toBe(5003 - 2000);
  });

  it('an order placed by staff follows the coupon line by line too', async () => {
    const s = await shop();
    const { orderId } = await s.op('createAdminOrder', {
      lines: ['p1', 'p2'].map(productId => ({ productId, quantity: 1 })),
      customerId: 'cust',
      couponCode: 'C',
      shippingAddress: address,
      actorId: 'staff',
    });
    await s.deliver(orderId);
    const back: Record<string, number> = {};
    for (const { row, ask } of await s.lineItems(orderId))
      back[row.product_id] = (await s.giveBack(orderId, { items: [ask] })).amount;
    expect(back).toEqual({ p1: 3003, p2: 7001 });
  });

  it('an order from before the change: never more than the goods cost, in any order, and what is completed stays', async () => {
    for (const sequence of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const s = await shop();
      const { orderId } = await s.op('createOrder', {
        lines: ['p1', 'p2', 'p3'].map(productId => ({ productId, quantity: 1 })),
        customerId: 'cust',
        couponCode: 'C',
        paymentMethod: 'cod',
        shippingAddress: address,
      });
      await s.deliver(orderId);
      const gone = await s.q(
        `DELETE FROM order_events WHERE to_status = 'discount_split' RETURNING id`
      );
      expect(gone).toHaveLength(1);
      const paid = 15341 - 2000;
      const lines = await s.lineItems(orderId);
      const books = async () =>
        JSON.stringify([
          await s.q(`SELECT * FROM returns WHERE status = 'completed' ORDER BY id`),
          await s.q('SELECT * FROM fiscal_documents ORDER BY id'),
          await s.q('SELECT * FROM journal_lines ORDER BY id'),
          await s.q('SELECT * FROM wallet_transactions ORDER BY id'),
        ]);
      let sum = 0;
      for (const i of sequence) {
        const { returnId, amount } = await s.giveBack(orderId, { items: [lines[i].ask] });
        sum += amount;
        expect(sum).toBeLessThanOrEqual(paid);
        const before = await books();
        const shown = await s.op('analyticsReturnMoney', { orderId });
        expect(shown.returns[returnId]).toMatchObject({ outside: amount, wallet: 0 });
        await s.op('analyticsRefundQuote', { orderId });
        const again = { returnId, refundMethod: 'cash', walletFeature: false, userId: 'u' };
        expect((await s.op('returnFinish', again)).replayed).toBe(true);
        expect(await books()).toBe(before);
      }
      expect(sum).toBe(paid);
    }
  });

  it("another store's return is never answered", async () => {
    const [a, b] = [await shop(), await shop()];
    const { orderId } = await a.op('createOrder', {
      lines: [{ productId: 'p2', quantity: 1 }],
      customerId: 'cust',
      paymentMethod: 'cod',
      shippingAddress: address,
    });
    await a.deliver(orderId);
    const { returnId } = await a.giveBack(orderId, {
      items: [(await a.lineItems(orderId))[0].ask],
    });
    expect((await b.op('analyticsReturnMoney', { returnIds: [returnId] })).returns).toEqual({});
    await a.q(`UPDATE returns SET store_id = 'other'`);
    expect((await a.op('analyticsReturnMoney', { returnIds: [returnId] })).returns).toEqual({});
  });
});
