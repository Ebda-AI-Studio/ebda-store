// Bundle checkout never sells a unit twice (real StoreDO on workerd, the same `createOrder` checkout uses). A box holds no stock
// of its own: its components do, so the demand of every box and every loose line of one order adds up on the same rows, and a
// refused order leaves no stock movement and no order behind.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Row = Record<string, any>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const address = { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' };

/** `products`: id -> units on the shelf. `bundles`: id -> the product ids of one box (one unit each). */
async function shop(products: Record<string, number>, bundles: Record<string, string[]>) {
  const store = `bs-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o1')`,
    store
  );
  for (const [id, inventory] of Object.entries(products))
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 1000, ?, 'active')`,
      id,
      store,
      id,
      id,
      inventory
    );
  for (const [id, items] of Object.entries(bundles)) {
    await q(
      `INSERT INTO bundles (id, store_id, name, slug, pricing_type, pricing_value) VALUES (?, ?, ?, ?, 'fixed_price', 1200)`,
      id,
      store,
      id,
      id
    );
    for (const productId of items)
      await q(
        `INSERT INTO bundle_items (id, bundle_id, product_id, quantity) VALUES (?, ?, ?, 1)`,
        `${id}-${productId}`,
        id,
        productId
      );
  }
  const order = async (boxes: Array<[string, number]>, loose: Array<[string, number]> = []) =>
    (await stub.moneyOp(
      store,
      'createOrder',
      encodeRpc({
        lines: loose.map(([productId, quantity]) => ({ productId, quantity })),
        bundles: boxes.map(([bundleId, quantity]) => ({ bundleId, quantity })),
        paymentMethod: 'paymob',
        shippingAddress: address,
      })
    )) as Answer;
  const stock = async () =>
    Object.fromEntries(
      (await q('SELECT id, inventory FROM products ORDER BY id')).map(r => [r.id, r.inventory])
    );
  const written = async () => ({
    orders: (await q('SELECT COUNT(*) AS n FROM orders'))[0].n,
    lines: (await q('SELECT COUNT(*) AS n FROM order_items'))[0].n,
    movements: (await q('SELECT COUNT(*) AS n FROM inventory_history'))[0].n,
  });
  return { order, stock, written };
}
const NOTHING = { orders: 0, lines: 0, movements: 0 };

describe('a bundle checkout never oversells a component', () => {
  it('two shoppers race for the last box: one order, the other is refused, the shelf ends at 0', async () => {
    const s = await shop({ dates: 100, honey: 1 }, { box: ['dates', 'honey'] });
    // two boxes of a one-box shelf first: the box still shows as available, so only the component stock can refuse it
    expect(await s.order([['box', 2]])).toMatchObject({ ok: false, code: 'OUT_OF_STOCK' });
    expect(await s.written()).toEqual(NOTHING);
    expect(await s.stock()).toEqual({ dates: 100, honey: 1 });

    const answers = await Promise.all([s.order([['box', 1]]), s.order([['box', 1]])]);
    expect(answers.filter(a => a.ok)).toHaveLength(1);
    expect(answers.find(a => !a.ok)).toMatchObject({ code: 'BUNDLE_NOT_PURCHASABLE' });
    expect(await s.written()).toEqual({ orders: 1, lines: 2, movements: 2 });
    expect(await s.stock()).toEqual({ dates: 99, honey: 0 });
  });

  it('two different bundles sharing a component cannot take its last unit twice', async () => {
    const s = await shop(
      { flour: 1, nuts: 100, oil: 100 },
      { a: ['flour', 'nuts'], b: ['flour', 'oil'] }
    );
    expect(
      await s.order([
        ['a', 1],
        ['b', 1],
      ])
    ).toMatchObject({ ok: false, code: 'OUT_OF_STOCK', status: 409 });
    expect(await s.written()).toEqual(NOTHING);
    expect(await s.stock()).toEqual({ flour: 1, nuts: 100, oil: 100 });
    // control: one of the two on its own is accepted and takes the unit
    expect(await s.order([['a', 1]])).toMatchObject({ ok: true });
    expect(await s.stock()).toEqual({ flour: 0, nuts: 99, oil: 100 });
  });

  it('a bundle and a loose unit of the same product cannot both take its last unit', async () => {
    const s = await shop({ filler: 100, sugar: 1 }, { c: ['filler', 'sugar'] });
    expect(await s.order([['c', 1]], [['sugar', 1]])).toMatchObject({
      ok: false,
      code: 'OUT_OF_STOCK',
      status: 409,
    });
    expect(await s.written()).toEqual(NOTHING);
    expect(await s.stock()).toEqual({ filler: 100, sugar: 1 });
    // control: the bundle on its own is accepted and takes the unit
    expect(await s.order([['c', 1]])).toMatchObject({ ok: true });
    expect(await s.stock()).toEqual({ filler: 99, sugar: 0 });
  });
});
