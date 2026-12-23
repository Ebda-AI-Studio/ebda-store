// Refusals that guard stock and money around an order (real StoreDO on workerd): a cancelled backorder line gives back only the
// stock it really owes, and a confirm, a coupon or a return that must not happen is refused with nothing written.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const address = { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' };
const DAY_MS = 86_400_000;

/** a shop with `p1` (1000 each, backorders allowed) and `stock` units of it */
async function shop(stock = 10) {
  const store = `org-${crypto.randomUUID()}`;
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
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, allow_backorder) VALUES ('p1', ?, 'Widget', 'widget', 1000, ?, 'active', 1)`,
    store,
    stock
  );
  const order = (quantity: number, extra: object = {}) => ({
    lines: [{ productId: 'p1', quantity }],
    paymentMethod: 'cod',
    shippingAddress: address,
    ...extra,
  });
  const onHand = async () =>
    (await q(`SELECT inventory FROM products WHERE id = 'p1'`))[0].inventory as number;
  const healed = async () =>
    (await q(`SELECT quantity FROM inventory_history WHERE type = 'return_stock'`)).map(
      r => r.quantity
    );
  return { store, op, ok, q, order, onHand, healed };
}

/** 5 units ordered against 2 on hand: the shelf reads -3 and one backorder line is open */
async function backordered() {
  const s = await shop(2);
  const { orderId } = await s.ok<{ orderId: string }>(
    'createOrder',
    s.order(5, { backorderEnabled: true })
  );
  const lineId = (await s.q('SELECT id FROM backorder_lines'))[0].id as string;
  const cancelLine = () =>
    s.ok('backorderCancel', { backorderLineId: lineId, reason: 'cannot supply' });
  expect(await s.onHand()).toBe(-3);
  return { ...s, orderId, cancelLine };
}

describe('cancelling a backorder line', () => {
  it('heals only the debt: 2 on hand, 5 ordered, cancelled, the shelf reads 0 and not 2', async () => {
    const s = await backordered();
    await s.cancelLine();
    expect(await s.onHand()).toBe(0);
    expect(await s.healed()).toEqual([3]);
  });

  it('adds no unit to a shelf that is no longer negative', async () => {
    const s = await backordered();
    await s.q(`UPDATE products SET inventory = 4 WHERE id = 'p1'`); // recounted since
    expect(await s.cancelLine()).toMatchObject({ found: true, stockRestored: 0 });
    expect(await s.onHand()).toBe(4);
    expect(await s.healed()).toEqual([]);
  });

  it('is not restored a second time by a second cancel or by the whole order cancel', async () => {
    const s = await backordered();
    await s.cancelLine();
    expect(await s.cancelLine()).toMatchObject({ replayed: true });
    expect(await s.onHand()).toBe(0);

    await s.ok('cancel', { orderId: s.orderId });
    // the 2 that were really on the shelf come back, the 3 already healed do not
    expect(await s.onHand()).toBe(2);
    expect(await s.healed()).toEqual([3, 2]);
  });
});

describe('a cancel that keeps the goods out of stock', () => {
  it('leaves the shelf as it is and still gives the coupon use back', async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO coupons (id, store_id, code, name, type, value, usage_limit, scope_product_ids, scope_category_ids) VALUES ('c1', ?, 'SEVEN', 'x', 'fixed', 100, 7, '[]', '[]')`,
      s.store
    );
    const { orderId } = await s.ok<{ orderId: string }>(
      'createOrder',
      s.order(4, { couponCode: 'SEVEN' })
    );
    await s.ok('cancel', { orderId, restoreInventory: false });
    expect(await s.onHand()).toBe(6);
    expect((await s.q('SELECT usage_count AS n FROM coupons'))[0].n).toBe(0);
    expect((await s.q('SELECT status FROM orders'))[0].status).toBe('cancelled');
  });
});

describe('an InstaPay confirmation', () => {
  it('is refused on a cash order, which stays unpaid', async () => {
    const s = await shop();
    const { orderId } = await s.ok<{ orderId: string }>('createOrder', s.order(1));
    const read = () => s.q('SELECT status, payment_status FROM orders');
    const before = await read();
    expect(await s.op('confirmPayment', { orderId })).toMatchObject({
      ok: false,
      code: 'INSTAPAY_NOT_AWAITING',
      status: 409,
    });
    expect(await read()).toEqual(before);
    expect(before[0].payment_status).toBe('unpaid');
  });
});

describe('a coupon with no value', () => {
  it('is refused at quote and at order, and writes nothing', async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO coupons (id, store_id, code, name, type, value, scope_product_ids, scope_category_ids) VALUES ('c1', ?, 'ZERO', 'x', 'percentage', 0, '[]', '[]')`,
      s.store
    );
    for (const name of ['quoteOrder', 'createOrder'])
      expect(await s.op(name, s.order(1, { couponCode: 'ZERO' })), name).toMatchObject({
        ok: false,
        code: 'COUPON_INVALID',
        status: 409,
      });
    expect((await s.q('SELECT COUNT(*) AS n FROM orders'))[0].n).toBe(0);
    expect((await s.q('SELECT usage_count AS n FROM coupons'))[0].n).toBe(0);
    expect(await s.onHand()).toBe(10);
  });
});

/** a paid, delivered cash order of one unit, delivered `daysAgo`, in a shop that takes returns for 14 days */
async function delivered(daysAgo: number) {
  const s = await shop();
  await s.q(
    `INSERT OR REPLACE INTO store_config (store_id, return_window_days) VALUES (?, 14)`,
    s.store
  );
  const { orderId } = await s.ok<{ orderId: string }>(
    'createOrder',
    s.order(1, { customerId: 'cust' })
  );
  await s.q(
    `UPDATE orders SET status = 'delivered', payment_status = 'paid', delivered_at = ? WHERE id = ?`,
    Date.now() - daysAgo * DAY_MS,
    orderId
  );
  const line = (await s.q('SELECT id, product_name FROM order_items'))[0];
  const ask = () =>
    s.op('returnCreate', {
      orderId,
      customerId: 'cust',
      type: 'return',
      reason: 'x',
      items: [
        { orderItemId: line.id, productId: 'p1', productName: line.product_name, quantity: 1 },
      ],
    });
  return { ...s, ask };
}

describe('a return', () => {
  it('asked for by the shopper after the window closed is refused; inside it, accepted', async () => {
    const late = await delivered(15);
    expect(await late.ask()).toMatchObject({
      ok: false,
      code: 'RETURN_WINDOW_CLOSED',
      status: 422,
    });
    expect((await late.q('SELECT COUNT(*) AS n FROM returns'))[0].n).toBe(0);

    const inTime = await delivered(13);
    expect((await inTime.ask()).ok).toBe(true);
  });

  it('cannot be paid out before the goods are received', async () => {
    const s = await delivered(1);
    const asked = await s.ask();
    if (!asked.ok) throw new Error(`returnCreate refused ${asked.code}`);
    const { returnId } = decodeRpc<{ returnId: string }>(asked.json);
    const claim = () => s.op('returnClaim', { returnId, refundMethod: 'cash' });
    const paid = async () => (await s.q('SELECT refunded_at FROM returns'))[0].refunded_at;

    for (const status of [null, 'approved']) {
      if (status) await s.ok('returnStatus', { returnId, status, userId: 'u' });
      expect(await claim(), status ?? 'pending').toMatchObject({
        ok: false,
        code: 'INVALID_STATUS',
        status: 400,
      });
      expect(await paid()).toBeNull();
    }
    // the missing receipt alone was the reason
    await s.ok('returnStatus', { returnId, status: 'received', userId: 'u' });
    expect((await claim()).ok).toBe(true);
    expect(await paid()).not.toBeNull();
  });
});
