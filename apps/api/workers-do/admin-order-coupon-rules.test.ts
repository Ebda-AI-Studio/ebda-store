// The coupon rules of a staff-placed order (real StoreDO on workerd): a refused coupon writes no order, takes no stock and
// uses nothing up.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;

/** a shop with `p1` (1000, 10 units) and one fixed coupon of 100, scoped to `scope` */
async function shop(scope: string[], active: 0 | 1) {
  const store = `aoc-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, 10, 'active')`,
    store
  );
  await q(
    `INSERT INTO coupons (id, store_id, code, name, type, value, is_active, scope_product_ids, scope_category_ids) VALUES ('c1', ?, 'ONLY', 'x', 'fixed', 100, ?, ?, '[]')`,
    store,
    active,
    JSON.stringify(scope)
  );
  const place = async (over: object = {}) =>
    (await stub.moneyOp(
      store,
      'createAdminOrder',
      encodeRpc({
        lines: [{ productId: 'p1', quantity: 1 }],
        shippingAddress: { firstName: 'A', lastName: 'B', phone: '01012345678' },
        actorId: 'admin',
        actorRole: 'store_admin',
        couponCode: 'ONLY',
        ...over,
      })
    )) as Answer;
  const state = async () => ({
    orders: (await q('SELECT COUNT(*) AS n FROM orders'))[0].n,
    stock: (await q('SELECT inventory AS n FROM products'))[0].n,
    uses: (await q('SELECT usage_count AS n FROM coupons'))[0].n,
  });
  return { q, place, state };
}
const UNTOUCHED = { orders: 0, stock: 10, uses: 0 };

describe('a coupon on a staff order', () => {
  it('scoped to a product the order does not hold is refused; scoped to one it holds, it takes 100 off', async () => {
    const miss = await shop(['other'], 1);
    expect(await miss.place()).toMatchObject({
      ok: false,
      code: 'COUPON_NOT_ELIGIBLE',
      status: 400,
    });
    expect(await miss.state()).toEqual(UNTOUCHED);

    const hit = await shop(['p1'], 1);
    const placed = await hit.place();
    if (!placed.ok) throw new Error(`refused ${placed.code}`);
    expect(decodeRpc<{ discount: number }>(placed.json).discount).toBe(100);
    expect((await hit.q('SELECT discount, total FROM orders'))[0]).toEqual({
      discount: 100,
      total: 900,
    });
  });

  it('switched off by the merchant stays off, override or not', async () => {
    const s = await shop([], 0);
    expect(
      await s.place({ overrideCouponRules: true, couponOverrideReason: 'regular customer' })
    ).toMatchObject({ ok: false, code: 'NOT_FOUND', status: 404 });
    expect(await s.state()).toEqual(UNTOUCHED);
  });
});
