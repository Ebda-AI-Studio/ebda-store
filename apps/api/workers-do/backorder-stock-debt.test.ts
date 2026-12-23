// The stock debt of a backordered sale (real StoreDO on workerd): a purchase order receipt pays it once before anything reaches
// the shelf, and a cancel gives back only what checkout really took.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;
const address = { name: 'A', phone: '+201001234567', area: 'Cairo', city: 'Cairo' };

/** a shop with one backorderable product `p1` holding `stock` units */
async function shop(stock: number) {
  const store = `bsd-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const read = async <T>(a: Answer, name: string): Promise<T> => {
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<T>(a.json);
  };
  const money = async <T = Row>(name: string, args: object) =>
    read<T>((await stub.moneyOp(store, name, encodeRpc(args))) as Answer, name);
  const goods = async <T = Row>(name: string, args: object) =>
    read<T>((await stub.stockOp(store, name, encodeRpc(args))) as Answer, name);
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  // the accounts a purchase order and its receipt post to
  for (const [id, code, type] of [
    ['a1200', '1200', 'asset'],
    ['a3000', '3000', 'equity'],
    ['a2000', '2000', 'liability'],
  ])
    await q(
      `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES (?, ?, ?, ?, ?, 1)`,
      id,
      store,
      code,
      code,
      type
    );
  await q(`INSERT INTO suppliers (id, store_id, name) VALUES ('sup1', ?, 'Sup')`, store);
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, cost_price, status, allow_backorder) VALUES ('p1', ?, 'Widget', 'widget', 1000, ?, 100, 'active', 1)`,
    store,
    stock
  );
  const order = (quantity: number, variantId?: string) =>
    money<{ orderId: string }>('createOrder', {
      lines: [{ productId: 'p1', variantId, quantity }],
      paymentMethod: 'cod',
      shippingAddress: address,
      backorderEnabled: true,
    });
  /** draft a purchase order of `qty` units of p1 and give the args that receive all of it */
  const draft = async (qty: number) => {
    const { id } = await goods<{ id: string }>('createPurchaseOrder', {
      supplierId: 'sup1',
      items: [{ productId: 'p1', qty, unitCost: 100 }],
    });
    const item = (await q('SELECT id FROM purchase_order_items WHERE po_id = ?', id))[0].id;
    return { poId: id, receipts: [{ poItemId: item, qtyReceived: qty }] };
  };
  const onHand = async () =>
    (await q(`SELECT inventory FROM products WHERE id = 'p1'`))[0].inventory as number;
  const healed = async () =>
    (await q(`SELECT quantity FROM inventory_history WHERE type = 'return_stock'`)).map(
      r => r.quantity
    );
  const lines = () => q('SELECT qty, qty_fulfilled FROM backorder_lines');
  return { money, goods, q, order, draft, onHand, healed, lines };
}

describe('receiving stock against a backorder', () => {
  it('heals the debt up to 0: 2 on hand, 5 ordered, 5 received', async () => {
    const s = await shop(2);
    await s.order(5);
    expect(await s.onHand()).toBe(-3);
    await s.goods('receivePurchaseOrder', await s.draft(5));
    expect(await s.onHand()).toBe(0);
    expect(await s.healed()).toEqual([3]);
    expect(await s.lines()).toEqual([{ qty: 5, qty_fulfilled: 5 }]);
  });

  it('puts only the remainder on the shelf: 4 owed, 7 received, 3 on hand', async () => {
    const s = await shop(0);
    await s.order(4);
    await s.goods('receivePurchaseOrder', await s.draft(7));
    expect(await s.onHand()).toBe(3);
  });

  it('two purchase orders received at once fulfil the backorder once', async () => {
    const s = await shop(2);
    await s.order(5);
    const orders = [await s.draft(5), await s.draft(5)];
    await Promise.all(orders.map(po => s.goods('receivePurchaseOrder', po)));
    expect(await s.lines()).toEqual([{ qty: 5, qty_fulfilled: 5 }]);
    expect(await s.healed()).toEqual([3]);
    // the first receipt clears the debt, all 5 of the second are free stock
    expect(await s.onHand()).toBe(5);
  });
});

describe('cancelling a backordered variant order', () => {
  it('returns the 2 units checkout took, not the 5 ordered', async () => {
    const s = await shop(0);
    await s.q(
      `INSERT INTO product_variants (id, product_id, title, price, inventory, is_active, allow_backorder) VALUES ('v1', 'p1', 'Only', 1000, 2, 1, 1)`
    );
    const stock = async () =>
      (await s.q(`SELECT inventory FROM product_variants WHERE id = 'v1'`))[0].inventory;
    const { orderId } = await s.order(5, 'v1');
    expect(await stock()).toBe(0);
    await s.money('cancel', { orderId });
    expect(await stock()).toBe(2);
  });
});
