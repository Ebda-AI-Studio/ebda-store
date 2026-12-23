// Who may have a discount, a bonus or a product (real StoreDO on workerd), and what one returned box puts back. Every refusal
// is followed by the same request with the one reason removed.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const PHONE = '+201001234567';

/** a shop with `p1` and `p2` (1000 each, 10 units each) and the member `cust` (PHONE) of the group `vip` */
async function shop() {
  const store = `deg-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object) =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
  const ok = async (name: string, args: object): Promise<Row> => {
    const a = await op(name, args);
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<Row>(a.json);
  };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await op('cancel', { orderId: 'nope' }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  await q(
    `INSERT INTO customer_groups (id, store_id, name, is_wholesale, pricing_mode, discount_bps) VALUES ('vip', ?, 'VIP', 0, 'percent_off', 0)`,
    store
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id, phone, group_id) VALUES ('crm', ?, 'A', 'B', 'cust', ?, 'vip')`,
    store,
    PHONE
  );
  for (const id of ['p1', 'p2'])
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 1000, 10, 'active')`,
      id,
      store,
      id,
      id
    );
  const coupon = (code: string, column: string, value: unknown) =>
    q(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids, ${column}) VALUES (?, ?, ?, 'x', 'fixed', 100, '[]', '[]', ?)`,
      code,
      store,
      code,
      value
    );
  const order = (extra: object = {}) => ({
    lines: [{ productId: 'p1', quantity: 1 }],
    paymentMethod: 'cod',
    shippingAddress: { name: 'A', phone: PHONE, area: 'Cairo', city: 'Cairo' },
    ...extra,
  });
  const staff = (phone: string, couponCode: string) => ({
    lines: [{ productId: 'p1', quantity: 1 }],
    shippingAddress: { firstName: 'A', lastName: 'B', phone },
    actorId: 'admin',
    actorRole: 'store_admin',
    couponCode,
  });
  const orders = async () => (await q('SELECT COUNT(*) AS n FROM orders'))[0].n as number;
  const stock = async () =>
    Object.fromEntries(
      (await q('SELECT id, inventory FROM products ORDER BY id')).map(r => [r.id, r.inventory])
    );
  return { store, op, ok, q, coupon, order, staff, orders, stock };
}

describe('a group coupon', () => {
  it("is refused to a guest typing a member's phone and given to the signed-in member", async () => {
    const s = await shop();
    await s.coupon('VIP', 'customer_group_id', 'vip');
    const asked = { couponCode: 'VIP' };
    expect(
      await s.op('createOrder', s.order({ ...asked, buyer: { kind: 'anonymous' } }))
    ).toMatchObject({ ok: false, code: 'COUPON_NOT_ELIGIBLE', status: 409 });
    expect(await s.orders()).toBe(0);

    await s.ok(
      'createOrder',
      s.order({ ...asked, customerId: 'cust', buyer: { kind: 'session', userId: 'cust' } })
    );
    expect((await s.q('SELECT discount FROM orders'))[0].discount).toBe(100);
  });
});

describe('a coupon on a staff order', () => {
  it('for first orders only is refused to a phone that has ordered, given to a new one', async () => {
    const s = await shop();
    await s.coupon('FIRST', 'first_order_only', 1);
    await s.ok('createOrder', s.order());
    expect(await s.op('createAdminOrder', s.staff('01001234567', 'FIRST'))).toMatchObject({
      ok: false,
      code: 'COUPON_NOT_ELIGIBLE',
      status: 400,
    });
    expect(await s.orders()).toBe(1);

    const given = await s.ok('createAdminOrder', s.staff('01112345678', 'FIRST'));
    expect(given.discount).toBe(100);
  });

  it('past its end date is refused and unused; before it, accepted', async () => {
    const s = await shop();
    await s.coupon('OLD', 'expires_at', Date.now() - 1000);
    expect(await s.op('createAdminOrder', s.staff(PHONE, 'OLD'))).toMatchObject({
      ok: false,
      code: 'COUPON_EXPIRED',
      status: 400,
    });
    expect(await s.orders()).toBe(0);
    expect((await s.q('SELECT usage_count AS n FROM coupons'))[0].n).toBe(0);

    await s.q('UPDATE coupons SET expires_at = ?', Date.now() + 3_600_000);
    expect((await s.ok('createAdminOrder', s.staff(PHONE, 'OLD'))).discount).toBe(100);
  });
});

describe('a product deleted after it was put in the cart', () => {
  it('is refused at checkout with no stock taken', async () => {
    const s = await shop();
    await s.q(`UPDATE products SET deleted_at = ? WHERE id = 'p1'`, Date.now());
    expect(await s.op('createOrder', s.order())).toMatchObject({
      ok: false,
      code: 'PRODUCT_UNAVAILABLE',
      status: 409,
    });
    expect(await s.orders()).toBe(0);
    expect(await s.stock()).toEqual({ p1: 10, p2: 10 });

    await s.q(`UPDATE products SET deleted_at = NULL WHERE id = 'p1'`);
    await s.ok('createOrder', s.order());
    expect(await s.stock()).toEqual({ p1: 9, p2: 10 });
  });
});

describe('returning one box of two', () => {
  // FINDING: the store database gives one bundle_group_id per cart ENTRY, and two boxes of one bundle are always one entry with
  // quantity 2 (cart_bundles is unique per cart and bundle), so a buyer of two cannot return one. Make it a plain `it` when fixed.
  it.fails("puts one box's components back and leaves the other box returnable", async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO bundles (id, store_id, name, slug, pricing_type, pricing_value) VALUES ('b', ?, 'B', 'b', 'fixed_price', 1500)`,
      s.store
    );
    await s.q(
      `INSERT INTO bundle_items (id, bundle_id, product_id, quantity) VALUES ('b1', 'b', 'p1', 1), ('b2', 'b', 'p2', 1)`
    );
    const { orderId } = await s.ok('createOrder', {
      ...s.order({ customerId: 'cust' }),
      lines: [],
      bundles: [{ bundleId: 'b', quantity: 2 }],
    });
    await s.q(
      `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
      Date.now() - 1000,
      orderId
    );
    expect(await s.stock()).toEqual({ p1: 8, p2: 8 });
    const boxes = (await s.q('SELECT DISTINCT bundle_group_id AS g FROM order_items')).map(
      r => r.g
    );
    expect(boxes).toHaveLength(2);

    const request = (box: string) => ({
      orderId,
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      bundleGroupIds: [box],
    });
    const { returnId } = await s.ok('returnCreate', request(boxes[0]));
    for (const status of ['approved', 'received'])
      await s.ok('returnStatus', { returnId, status, userId: 'u' });
    const args = { returnId, refundMethod: 'cash', walletFeature: false };
    await s.ok('returnClaim', args);
    expect((await s.ok('returnFinish', { ...args, userId: 'u' })).refundAmount).toBe(1500);
    expect(await s.stock()).toEqual({ p1: 9, p2: 9 });

    expect((await s.op('returnCreate', request(boxes[1]))).ok).toBe(true);
  });
});

describe('the welcome points', () => {
  it('are given once: a second join is refused and adds nothing', async () => {
    const s = await shop();
    await s.q(
      `INSERT OR REPLACE INTO store_config (store_id, loyalty_enabled) VALUES (?, 1)`,
      s.store
    );
    const join = () => s.op('loyaltyInit', { customerId: 'cust', featureEnabled: true });
    expect((await join()).ok).toBe(true);
    expect(await join()).toMatchObject({ ok: false, code: 'ALREADY_EXISTS', status: 400 });
    expect((await s.q('SELECT points FROM loyalty_points'))[0].points).toBe(100);
    expect((await s.q('SELECT COUNT(*) AS n FROM loyalty_transactions'))[0].n).toBe(1);
  });
});
