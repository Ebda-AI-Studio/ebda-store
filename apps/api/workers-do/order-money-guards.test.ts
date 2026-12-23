// Money rules of an order after checkout (real StoreDO on workerd): goods never leave on an unconfirmed transfer, a cancelled
// hold cannot be confirmed, a box is returned once and whole, and a cancel gives stock and the coupon use back exactly once.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const address = { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' };

/** a shop with `p1` (10 units) and `p2` (10 units), 1000 each */
async function shop() {
  const store = `omg-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object) =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  const ok = async <T = Row>(name: string, args: object): Promise<T> => {
    const a = await op(name, args);
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<T>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await op('cancel', { orderId: 'nope' }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  for (const id of ['p1', 'p2'])
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 1000, 10, 'active')`,
      id,
      store,
      id,
      id
    );
  const stock = async () =>
    Object.fromEntries(
      (await q('SELECT id, inventory FROM products ORDER BY id')).map(r => [r.id, r.inventory])
    );
  return { store, op, ok, q, stock };
}

/** an InstaPay order on hold with its pending payment; `expiresAt` is the confirmation window's end */
async function held(s: Awaited<ReturnType<typeof shop>>, expiresAt: number) {
  const { orderId, total } = await s.ok<{ orderId: string; total: number }>('createOrder', {
    lines: [{ productId: 'p1', quantity: 2 }],
    shippingAddress: address,
    paymentMethod: 'instapay',
  });
  // written directly: the initiate step's entity-index write needs D1
  await s.q(
    `UPDATE orders SET status = 'awaiting_payment_confirmation', payment_confirmation_expires_at = ? WHERE id = ?`,
    expiresAt,
    orderId
  );
  await s.q(
    `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at) VALUES ('pay', ?, 'instapay', 'pending', ?, 'EGP', '{}', 1, 1)`,
    orderId,
    total
  );
  const state = async () => ({
    order: (await s.q('SELECT status, payment_status FROM orders WHERE id = ?', orderId))[0],
    payment: (await s.q(`SELECT status, paid_at FROM payments WHERE id = 'pay'`))[0],
  });
  return { orderId, state };
}

describe('an InstaPay hold', () => {
  it('cannot be shipped, delivered or processed while no money is confirmed', async () => {
    const s = await shop();
    const h = await held(s, Date.now() + 3_600_000);
    for (const status of ['processing', 'shipped', 'delivered'])
      expect(await s.op('orderStatus', { orderId: h.orderId, status }), status).toMatchObject({
        ok: false,
        code: 'INVALID_STATUS_TRANSITION',
        status: 400,
      });
    expect(await h.state()).toEqual({
      order: { status: 'awaiting_payment_confirmation', payment_status: 'unpaid' },
      payment: { status: 'pending', paid_at: null },
    });
  });

  it('cannot be confirmed after the expiry sweep cancelled it, and its stock came back once', async () => {
    const s = await shop();
    const h = await held(s, Date.now() - 1000);
    expect(await s.stock()).toEqual({ p1: 8, p2: 10 });
    expect(await s.ok('expireHold', { orderId: h.orderId })).toBe('expired');

    expect(await s.op('confirmPayment', { orderId: h.orderId })).toMatchObject({
      ok: false,
      code: 'INSTAPAY_ORDER_CANCELLED',
      status: 409,
    });
    expect(await h.state()).toEqual({
      order: { status: 'cancelled', payment_status: 'unpaid' },
      payment: { status: 'expired', paid_at: null },
    });
    expect(await s.stock()).toEqual({ p1: 10, p2: 10 });
  });
});

/** a delivered cash order of one box (p1 + p2) */
async function boxed() {
  const s = await shop();
  await s.q(
    `INSERT INTO bundles (id, store_id, name, slug, pricing_type, pricing_value) VALUES ('b', ?, 'B', 'b', 'fixed_price', 1500)`,
    s.store
  );
  await s.q(
    `INSERT INTO bundle_items (id, bundle_id, product_id, quantity) VALUES ('b1', 'b', 'p1', 1), ('b2', 'b', 'p2', 1)`
  );
  const { orderId } = await s.ok<{ orderId: string }>('createOrder', {
    lines: [],
    bundles: [{ bundleId: 'b', quantity: 1 }],
    paymentMethod: 'cod',
    shippingAddress: address,
  });
  await s.q(
    `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
    Date.now() - 1000,
    orderId
  );
  const lines = await s.q(
    'SELECT id, product_id, product_name, bundle_group_id FROM order_items WHERE order_id = ? ORDER BY product_id',
    orderId
  );
  const request = (what: object) =>
    s.op('returnCreate', { orderId, byMerchant: true, type: 'return', reason: 'x', ...what });
  const written = async () => ({
    returns: (await s.q('SELECT COUNT(*) AS n FROM returns'))[0].n,
    lines: (await s.q('SELECT COUNT(*) AS n FROM return_items'))[0].n,
  });
  return { lines, request, written };
}

describe('a returned box', () => {
  it('cannot be claimed a second time', async () => {
    const o = await boxed();
    const bundleGroupIds = [o.lines[0].bundle_group_id];
    expect((await o.request({ bundleGroupIds })).ok).toBe(true);
    expect(await o.request({ bundleGroupIds })).toMatchObject({
      ok: false,
      code: 'INVALID_QUANTITY',
      status: 400,
    });
    expect(await o.written()).toEqual({ returns: 1, lines: 2 });
  });

  it('cannot be returned one component at a time', async () => {
    const o = await boxed();
    const [line] = o.lines;
    expect(
      await o.request({
        items: [
          {
            orderItemId: line.id,
            productId: line.product_id,
            productName: line.product_name,
            quantity: 1,
          },
        ],
      })
    ).toMatchObject({ ok: false, code: 'bundle_returns_are_atomic', status: 422 });
    expect(await o.written()).toEqual({ returns: 0, lines: 0 });
  });
});

describe('cancelling an order with a coupon', () => {
  it('gives its stock and its one coupon use back once, however often it is cancelled', async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c1', ?, 'SEVEN', 'x', 'fixed', 100, 7, '[]', '[]')`,
      s.store
    );
    const place = () =>
      s.ok<{ orderId: string }>('createOrder', {
        lines: [{ productId: 'p1', quantity: 1 }],
        couponCode: 'SEVEN',
        paymentMethod: 'cod',
        shippingAddress: address,
      });
    const first = await place();
    await place(); // a second use, so a double release would show
    const uses = async () => (await s.q(`SELECT usage_count AS n FROM coupons`))[0].n;
    expect(await uses()).toBe(2);
    expect(await s.stock()).toEqual({ p1: 8, p2: 10 });

    for (let i = 0; i < 2; i++) await s.ok('cancel', { orderId: first.orderId });
    expect(await uses()).toBe(1);
    expect(await s.stock()).toEqual({ p1: 9, p2: 10 });
  });
});
