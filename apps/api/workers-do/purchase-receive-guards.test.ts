// Purchase order receive guards (real StoreDO on workerd): a received order cannot be cancelled or received again, and a
// variant disabled after the draft takes no stock and no new cost.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;

/** `p1` (10 units, cost 100) and `p2` with one variant `v1` (10 units, cost 100) */
async function shop() {
  const store = `po-${crypto.randomUUID()}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const op = async (name: string, args: object) =>
    (await stub.stockOp(store, name, encodeRpc(args))) as Answer;
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  await op('setProduct', { productId: 'nope', quantity: 0 }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
    store
  );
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
  for (const id of ['p1', 'p2'])
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, cost_price, status) VALUES (?, ?, ?, ?, 1000, 10, 100, 'active')`,
      id,
      store,
      id,
      id
    );
  await q(
    `INSERT INTO product_variants (id, product_id, title, price, inventory, cost_price, is_active) VALUES ('v1', 'p2', 'M', 1000, 10, 100, 1)`
  );
  /** draft a PO of 10 units at 300 and give its one receipt line */
  const draft = async (line: { productId: string; variantId?: string }) => {
    const made = await op('createPurchaseOrder', {
      supplierId: 'sup1',
      items: [{ ...line, qty: 10, unitCost: 300 }],
    });
    if (!made.ok) throw new Error(`draft refused ${made.code}`);
    const { id } = decodeRpc<{ id: string }>(made.json);
    const item = (await q('SELECT id FROM purchase_order_items WHERE po_id = ?', id))[0].id;
    return { id, receive: { poId: id, receipts: [{ poItemId: item, qtyReceived: 10 }] } };
  };
  const po = async (id: string) =>
    (await q('SELECT status FROM purchase_orders WHERE id = ?', id))[0].status;
  return { op, q, draft, po };
}

describe('receiving a purchase order', () => {
  it('a received one cannot be cancelled or received again; a cancelled one cannot be received', async () => {
    const s = await shop();
    const p1 = async () =>
      (await s.q(`SELECT inventory, cost_price FROM products WHERE id = 'p1'`))[0];

    const dropped = await s.draft({ productId: 'p1' });
    expect((await s.op('cancelPurchaseOrder', { id: dropped.id })).ok).toBe(true);
    expect(await s.op('receivePurchaseOrder', dropped.receive)).toMatchObject({
      ok: false,
      code: 'PO_NOT_RECEIVABLE',
      status: 409,
    });
    expect(await p1()).toEqual({ inventory: 10, cost_price: 100 });

    const taken = await s.draft({ productId: 'p1' });
    expect((await s.op('receivePurchaseOrder', taken.receive)).ok).toBe(true);
    expect(await s.op('cancelPurchaseOrder', { id: taken.id })).toMatchObject({
      ok: false,
      code: 'PO_ALREADY_RECEIVED',
      status: 409,
    });
    expect(await s.op('receivePurchaseOrder', taken.receive)).toMatchObject({
      ok: false,
      code: 'PO_NOT_RECEIVABLE',
      status: 409,
    });
    expect(await s.po(taken.id)).toBe('received');
    // 10 on hand at 100 + 10 received at 300
    expect(await p1()).toEqual({ inventory: 20, cost_price: 200 });
  });

  it('a variant disabled after the draft is refused, leaving its stock and cost untouched', async () => {
    const s = await shop();
    const order = await s.draft({ productId: 'p2', variantId: 'v1' });
    await s.q(`UPDATE product_variants SET is_active = 0 WHERE id = 'v1'`);
    const v1 = async () =>
      (await s.q(`SELECT inventory, cost_price FROM product_variants WHERE id = 'v1'`))[0];
    const before = await s.po(order.id);

    expect(await s.op('receivePurchaseOrder', order.receive)).toMatchObject({
      ok: false,
      code: 'VARIANT_INACTIVE',
      status: 409,
    });
    expect(await v1()).toEqual({ inventory: 10, cost_price: 100 });
    expect(await s.po(order.id)).toBe(before);
    expect((await s.q('SELECT COUNT(*) AS n FROM inventory_history'))[0].n).toBe(0);
  });
});
