import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// D2b twin of tests/integration/accounting-cross-tenant.test.ts (audit P0-1 / P0-2), on real workerd (StoreDO SQLite).
// Two stores, each its own Durable Object. As the ATTACKER store, the accounting stock ops are called with the VICTIM's
// product / variant / supplier ids (harvested from the public storefront). Each case asserts BOTH that the call is refused
// (NOT_FOUND / 404) AND that the victim's rows are byte-identical afterwards, a refusal that still wrote would fail.
// A control proves the same ops still work for the store's own ids, so the refusals are not a broken instrument.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const ATT = 'xt-attacker';
const VIC = 'xt-victim';
const VICTIM_STOCK = 42;
const VICTIM_VARIANT_STOCK = 17;
const op = async (store: string, name: string, args: object) =>
  (await stubFor(store).stockOp(store, name, encodeRpc(args))) as Answer;
const refusal = (a: Answer) => (a.ok ? 'no error' : `${a.code}/${a.status}`);

async function seed(store: string) {
  const stub = stubFor(store);
  await op(store, 'setProduct', { productId: 'nope', quantity: 0 }); // binds the store (a refusal, nothing written)
  await runInDurableObject(stub, (_i, s) => {
    const sql = s.storage.sql;
    sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, cost_price, status) VALUES (?, ?, 'Product', ?, 5000, ?, 100, 'active')`,
      `prod-${store}`,
      store,
      `product-${store}`,
      store === VIC ? VICTIM_STOCK : 5
    );
    if (store === VIC) {
      sql.exec(
        `INSERT INTO product_variants (id, product_id, title, price, inventory) VALUES ('var-victim', 'prod-${VIC}', 'Victim Variant', 5000, ?)`,
        VICTIM_VARIANT_STOCK
      );
      sql.exec(
        `INSERT INTO suppliers (id, store_id, name) VALUES ('sup-victim', ?, 'Victim Supplier')`,
        store
      );
    }
  });
}
const fingerprint = (store: string) =>
  runInDurableObject(stubFor(store), (_i, s) => {
    const sql = s.storage.sql;
    const n = (t: string) => sql.exec(`SELECT count(*) AS n FROM ${t}`).one().n as number;
    return {
      products: sql.exec('SELECT id, inventory FROM products ORDER BY id').toArray(),
      variants: sql.exec('SELECT id, inventory FROM product_variants ORDER BY id').toArray(),
      adjustments: n('stock_adjustments'),
      adjustmentItems: n('stock_adjustment_items'),
      purchaseOrders: n('purchase_orders'),
      purchaseOrderItems: n('purchase_order_items'),
      history: n('inventory_history'),
    };
  });
const own = (store: string) =>
  runInDurableObject(
    stubFor(store),
    (_i, s) =>
      s.storage.sql.exec(`SELECT inventory FROM products WHERE id = 'prod-${store}'`).one()
        .inventory as number
  );

describe('accounting stock ops refuse cross-tenant ids (two real StoreDOs)', () => {
  it('seeds two stores; the victim holds the product, variant and supplier', async () => {
    await seed(ATT);
    await seed(VIC);
    const f = await fingerprint(VIC);
    expect(f.products).toEqual([{ id: `prod-${VIC}`, inventory: VICTIM_STOCK }]);
    expect(f.variants).toEqual([{ id: 'var-victim', inventory: VICTIM_VARIANT_STOCK }]);
  });

  it('refuses a stock adjustment naming another store’s VARIANT (P0-1) and leaves the victim untouched', async () => {
    const before = await fingerprint(VIC);
    const a = await op(ATT, 'createStockAdjustment', {
      type: 'cycle_count',
      items: [{ productId: `prod-${VIC}`, variantId: 'var-victim', newQty: 0 }],
    });
    expect(refusal(a)).toBe('NOT_FOUND/404');
    expect(await fingerprint(VIC)).toEqual(before);
    expect((await fingerprint(ATT)).adjustments).toBe(0);
  });

  it('refuses a stock adjustment naming another store’s PRODUCT (P0-1) and leaves the victim untouched', async () => {
    const before = await fingerprint(VIC);
    const a = await op(ATT, 'createStockAdjustment', {
      type: 'cycle_count',
      items: [{ productId: `prod-${VIC}`, newQty: 0 }],
    });
    expect(refusal(a)).toBe('NOT_FOUND/404');
    expect(await fingerprint(VIC)).toEqual(before);
    expect((await fingerprint(ATT)).adjustments).toBe(0);
  });

  it('refuses a purchase order naming another store’s product/variant (P0-2) and leaves the victim untouched', async () => {
    const before = await fingerprint(VIC);
    const a = await op(ATT, 'createPurchaseOrder', {
      supplierId: 'sup-victim',
      items: [{ productId: `prod-${VIC}`, variantId: 'var-victim', qty: 5, unitCost: 100 }],
    });
    expect(refusal(a)).toBe('NOT_FOUND/404');
    expect(await fingerprint(VIC)).toEqual(before);
    expect((await fingerprint(ATT)).purchaseOrders).toBe(0);
  });

  it('refuses a purchase order naming another store’s SUPPLIER (P0-2 read path)', async () => {
    const before = await fingerprint(VIC);
    // the attacker uses its OWN product so only the supplier id is foreign
    const a = await op(ATT, 'createPurchaseOrder', {
      supplierId: 'sup-victim',
      items: [{ productId: `prod-${ATT}`, qty: 1, unitCost: 100 }],
    });
    expect(refusal(a)).toBe('NOT_FOUND/404');
    expect(await fingerprint(VIC)).toEqual(before);
    expect((await fingerprint(ATT)).purchaseOrders).toBe(0);
  });

  it('still allows a store to adjust its OWN stock (control)', async () => {
    const created = await op(ATT, 'createStockAdjustment', {
      type: 'cycle_count',
      items: [{ productId: `prod-${ATT}`, newQty: 9 }],
    });
    expect(created.ok).toBe(true);
    const d = decodeRpc((created as { ok: true; json: string }).json) as any;
    const posted = await op(ATT, 'postStockAdjustment', { id: d.id });
    expect(posted.ok).toBe(true);
    expect(await own(ATT)).toBe(9);
    expect((await fingerprint(VIC)).products).toEqual([
      { id: `prod-${VIC}`, inventory: VICTIM_STOCK },
    ]);
  });
});
