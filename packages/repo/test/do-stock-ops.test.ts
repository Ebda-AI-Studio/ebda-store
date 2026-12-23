// PR D2a (Ruling CF-STOCK-1): the stock operations of the StoreDO on the real DO schema (node:sqlite).
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureStockOpsSchema, runStockOp, upsertWarehouseStock } from '../src/do/stock-ops';
import { MoneyError } from '../src/do/sync-sql';

const S = 's1';
function rig() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureStockOpsSchema(db);
  raw.exec(`
    INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES
      ('p1', 's1', 'Plain', 'plain', 1000, 10, 'active'),
      ('pv', 's1', 'Shirt', 'shirt', 0, 0, 'active'),
      ('gone', 's1', 'Gone', 'gone', 1, 5, 'active');
    UPDATE products SET deleted_at = 1 WHERE id = 'gone';
    INSERT INTO product_variants (id, product_id, title, price, inventory) VALUES ('v1', 'pv', 'M', 100, 3), ('v2', 'pv', 'L', 100, 4);
  `);
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  const op = (name: string, args: Record<string, unknown>, key?: string) =>
    runStockOp(db, S, name, args, key) as any;
  const code = (name: string, args: Record<string, unknown>): string => {
    try {
      op(name, args);
    } catch (e) {
      return `${(e as MoneyError).code}/${(e as MoneyError).status}`;
    }
    return 'no error';
  };
  return { raw, db, q, op, code };
}
const inv = (r: ReturnType<typeof rig>, id: string) =>
  r.q('SELECT inventory FROM products WHERE id = ?', id)[0].inventory as number;

describe('adjustProduct / setProduct', () => {
  it('moves stock, records the history row, refuses below zero and variant products', () => {
    const r = rig();
    const out = r.op('adjustProduct', {
      productId: 'p1',
      quantity: -4,
      type: 'manual_remove',
      reason: 'broken',
      userId: 'u1',
    });
    expect(out).toMatchObject({ previousStock: 10, newStock: 6 });
    expect(inv(r, 'p1')).toBe(6);
    expect(
      r.q(
        'SELECT type, quantity, previous_stock, new_stock, reason, created_by FROM inventory_history'
      )
    ).toEqual([
      {
        type: 'manual_remove',
        quantity: -4,
        previous_stock: 10,
        new_stock: 6,
        reason: 'broken',
        created_by: 'u1',
      },
    ]);
    expect(r.code('adjustProduct', { productId: 'p1', quantity: -7, type: 'manual_remove' })).toBe(
      'INSUFFICIENT_STOCK/400'
    );
    expect(inv(r, 'p1')).toBe(6);
    expect(r.code('adjustProduct', { productId: 'pv', quantity: 1, type: 'manual_add' })).toBe(
      'VARIANT_PRODUCT/400'
    );
    expect(r.code('adjustProduct', { productId: 'gone', quantity: 1, type: 'manual_add' })).toBe(
      'NOT_FOUND/404'
    );
    expect(r.code('adjustProduct', { productId: 'p1', quantity: 1, type: 'nope' })).toBe(
      'BAD_ARGS/400'
    );
  });

  it('is scoped to the store: another store id finds nothing', () => {
    const r = rig();
    expect(() =>
      runStockOp(r.db, 'other', 'adjustProduct', {
        productId: 'p1',
        quantity: 1,
        type: 'manual_add',
      })
    ).toThrow(/Product not found/);
  });

  it('setProduct writes an absolute count with the default reason', () => {
    const r = rig();
    r.op('setProduct', { productId: 'p1', quantity: 25 });
    expect(inv(r, 'p1')).toBe(25);
    expect(r.q('SELECT type, quantity, reason FROM inventory_history')[0]).toEqual({
      type: 'adjustment',
      quantity: 15,
      reason: 'Inventory count adjustment',
    });
    expect(r.code('setProduct', { productId: 'p1', quantity: -1 })).toBe('BAD_ARGS/400');
  });
});

describe('bulkAdjustProducts', () => {
  it('a bad row fails alone and the rest apply with one history row each', () => {
    const r = rig();
    const out = r.op('bulkAdjustProducts', {
      adjustments: [
        { productId: 'p1', quantity: 5, type: 'manual_add' },
        { productId: 'nope', quantity: 1, type: 'manual_add' },
        { productId: 'pv', quantity: 1, type: 'manual_add' },
        { productId: 'p1', quantity: -100, type: 'manual_remove' },
      ],
    });
    expect(out).toMatchObject({ successful: 1, failed: 3 });
    expect(out.errors).toEqual([
      'Product nope: NOT_FOUND',
      'Shirt: tracks stock on its variants — adjust the variant inventory instead',
      'Product p1: INSUFFICIENT_STOCK',
    ]);
    expect(inv(r, 'p1')).toBe(15);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(1);
  });
});

describe('every stock write has a movement row with reason and actor (Ruling INV-AUDIT-3)', () => {
  it('setVariantInventory records the variant before/after, the actor and a reason; an unchanged value writes none', () => {
    const r = rig();
    r.op('setVariantInventory', {
      productId: 'pv',
      updates: [
        { variantId: 'v1', inventory: 9 },
        { variantId: 'v2', inventory: 4 }, // unchanged
      ],
      userId: 'u1',
      reason: 'stocktake',
    });
    const rows = r.q('SELECT * FROM inventory_history');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      product_id: 'pv',
      type: 'adjustment',
      quantity: 6,
      previous_stock: 3,
      new_stock: 9,
      reason: 'stocktake',
      created_by: 'u1',
    });
  });

  it('setWarehouseStock records a row in the adjustWarehouseStock shape (warehouse before/after, reference = warehouse)', () => {
    const r = rig();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w1', 's1', 'Main', 'MAIN', 1)`
    );
    r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 7, userId: 'u2' });
    const rows = r.q('SELECT * FROM inventory_history');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      product_id: 'p1',
      type: 'adjustment',
      new_stock: 7,
      reference: 'w1',
      created_by: 'u2',
    });
    expect(rows[0].reason).toContain('[Warehouse: MAIN]');
  });
});

describe('setVariantInventory', () => {
  it('sets per variant; a variant of another product fails alone; a missing product is 404', () => {
    const r = rig();
    const out = r.op('setVariantInventory', {
      productId: 'pv',
      updates: [
        { variantId: 'v1', inventory: 9 },
        { variantId: 'zzz', inventory: 1 },
      ],
    });
    expect(out).toMatchObject({ updated: 1, failed: 1 });
    expect(r.q('SELECT inventory FROM product_variants WHERE id = ?', 'v1')[0].inventory).toBe(9);
    expect(r.code('setVariantInventory', { productId: 'nope', updates: [] })).toBe('NOT_FOUND/404');
  });

  it('with `expected` the typed number is written only when the stock is still the seen one (a compare, not a delta)', () => {
    const r = rig();
    // seen 3 (the rig), typed 8: written as 8, one history row 3 -> 8
    const out = r.op('setVariantInventory', {
      productId: 'pv',
      updates: [{ variantId: 'v1', inventory: 8, expected: 3 }],
    });
    expect(out).toMatchObject({ updated: 1, failed: 0 });
    expect(r.q('SELECT inventory FROM product_variants WHERE id = ?', 'v1')[0].inventory).toBe(8);
    const h = r.q(
      'SELECT quantity, previous_stock, new_stock FROM inventory_history ORDER BY rowid DESC LIMIT 1'
    )[0];
    expect(h).toMatchObject({ quantity: 5, previous_stock: 3, new_stock: 8 });
  });

  it('a sale between load and save: STOCK_CHANGED with the live number, the sale stays, nothing written', () => {
    const r = rig();
    const before = r.q('SELECT count(*) AS n FROM inventory_history')[0].n as number;
    // merchant saw 10, the stock is 3 now (sales), typed 12
    const out = r.op('setVariantInventory', {
      productId: 'pv',
      updates: [{ variantId: 'v1', inventory: 12, expected: 10 }],
    }) as {
      updated: number;
      failed: number;
      results: Array<{ reason?: string; current?: number }>;
    };
    expect(out).toMatchObject({ updated: 0, failed: 1 });
    expect(out.results[0]).toMatchObject({ reason: 'STOCK_CHANGED', current: 3 });
    expect(r.q('SELECT inventory FROM product_variants WHERE id = ?', 'v1')[0].inventory).toBe(3);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(before);
  });

  it('the same save twice: the second finds live = typed, succeeds, writes nothing and no second history row', () => {
    const r = rig();
    const save = () =>
      r.op('setVariantInventory', {
        productId: 'pv',
        updates: [{ variantId: 'v1', inventory: 8, expected: 3 }],
      });
    save();
    const rows = r.q('SELECT count(*) AS n FROM inventory_history')[0].n as number;
    expect(save()).toMatchObject({ updated: 1, failed: 0 });
    expect(r.q('SELECT inventory FROM product_variants WHERE id = ?', 'v1')[0].inventory).toBe(8);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(rows);
  });
});

describe('setVariantActive', () => {
  it('flips is_active with a quantity-0 history row when the variant holds units; no-op and missing rows', () => {
    const r = rig();
    const units = r.q('SELECT inventory FROM product_variants WHERE id = ?', 'v1')[0]
      .inventory as number;
    const before = r.q('SELECT count(*) AS n FROM inventory_history')[0].n as number;
    const off = r.op('setVariantActive', { productId: 'pv', variantId: 'v1', isActive: false });
    expect(off).toMatchObject({ changed: true });
    expect(r.q('SELECT is_active FROM product_variants WHERE id = ?', 'v1')[0].is_active).toBe(0);
    const h = r.q(
      'SELECT quantity, previous_stock, new_stock, reference FROM inventory_history ORDER BY rowid DESC LIMIT 1'
    )[0];
    if (units !== 0) {
      expect(h).toMatchObject({
        quantity: 0,
        previous_stock: units,
        new_stock: units,
        reference: 'variant:v1',
      });
      expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(before + 1);
    } else expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(before);
    expect(r.op('setVariantActive', { productId: 'pv', variantId: 'v1', isActive: false })).toEqual(
      {
        changed: false,
        historyId: null,
      }
    );
    expect(r.code('setVariantActive', { productId: 'pv', variantId: 'zzz', isActive: true })).toBe(
      'NOT_FOUND/404'
    );
    expect(r.code('setVariantActive', { productId: 'nope', variantId: 'v1', isActive: true })).toBe(
      'NOT_FOUND/404'
    );
    expect(r.code('setVariantActive', { productId: 'pv', variantId: 'v1', isActive: 'yes' })).toBe(
      'BAD_ARGS/400'
    );
  });
});

describe('warehouses', () => {
  function withWh() {
    const r = rig();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w1', 's1', 'Main', 'MAIN', 1), ('w2', 's1', 'Second', 'SEC', 0)`
    );
    return r;
  }
  it('set + adjust keep the aggregate equal to the sum, floor at zero, and audit', () => {
    const r = withWh();
    expect(r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 7 })).toEqual({
      quantity: 7,
    });
    expect(r.op('setWarehouseStock', { warehouseId: 'w2', productId: 'p1', quantity: 5 })).toEqual({
      quantity: 5,
    });
    expect(inv(r, 'p1')).toBe(12);
    expect(
      r.op('adjustWarehouseStock', {
        warehouseId: 'w1',
        productId: 'p1',
        delta: -20,
        reason: 'lost',
      })
    ).toEqual({ newQuantity: 0 });
    expect(inv(r, 'p1')).toBe(5);
    expect(
      r.q(
        "SELECT type, quantity, previous_stock, new_stock, reason, reference FROM inventory_history WHERE type = 'manual_remove'"
      )[0]
    ).toEqual({
      type: 'manual_remove',
      quantity: -20,
      previous_stock: 7,
      new_stock: 0,
      reason: '[Warehouse: MAIN] lost',
      reference: 'w1',
    });
    expect(
      r.q(
        'SELECT count(*) AS n FROM warehouse_stock WHERE product_id = ? AND variant_id IS NULL',
        'p1'
      )[0].n
    ).toBe(2);
  });
  it('#632: a warehouse edit after a sale never resurrects the sold units (sale -> adjust -> aggregate)', () => {
    const r = withWh();
    r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 10 });
    expect(inv(r, 'p1')).toBe(10);
    // a checkout sells 4: it decrements the aggregate only, the warehouse shadow still says 10
    r.raw.exec(`UPDATE products SET inventory = 6 WHERE id = 'p1'`);
    r.op('adjustWarehouseStock', {
      warehouseId: 'w1',
      productId: 'p1',
      delta: 5,
      reason: 'delivery',
    });
    expect(inv(r, 'p1')).toBe(11); // was 15: four phantom units
    expect(
      r.q(`SELECT quantity FROM warehouse_stock WHERE warehouse_id = 'w1' AND product_id = 'p1'`)[0]
        .quantity
    ).toBe(11);
  });
  it('#632: two warehouses, a sale, then an edit of the OTHER warehouse: the aggregate stays real', () => {
    const r = withWh();
    r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 7 });
    r.op('setWarehouseStock', { warehouseId: 'w2', productId: 'p1', quantity: 5 });
    r.raw.exec(`UPDATE products SET inventory = 8 WHERE id = 'p1'`); // 4 sold
    r.op('adjustWarehouseStock', { warehouseId: 'w2', productId: 'p1', delta: 1 });
    expect(inv(r, 'p1')).toBe(9); // was 13
    r.op('setWarehouseStock', { warehouseId: 'w2', productId: 'p1', quantity: 2 });
    expect(inv(r, 'p1')).toBe(5); // the default warehouse absorbed the sale: 3 + 2
  });
  it('variant rows aggregate onto the variant; refusals match the Postgres codes', () => {
    const r = withWh();
    r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'pv', variantId: 'v1', quantity: 2 });
    r.op('adjustWarehouseStock', { warehouseId: 'w2', productId: 'pv', variantId: 'v1', delta: 3 });
    expect(r.q('SELECT inventory FROM product_variants WHERE id = ?', 'v1')[0].inventory).toBe(5);
    expect(r.code('setWarehouseStock', { warehouseId: 'w1', productId: 'pv', quantity: 1 })).toBe(
      'VARIANT_PRODUCT/400'
    );
    expect(r.code('setWarehouseStock', { warehouseId: 'nope', productId: 'p1', quantity: 1 })).toBe(
      'WAREHOUSE_NOT_FOUND/404'
    );
    expect(r.code('setWarehouseStock', { warehouseId: 'w1', productId: 'nope', quantity: 1 })).toBe(
      'PRODUCT_NOT_FOUND/404'
    );
    expect(r.code('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: -1 })).toBe(
      'INVALID_QUANTITY/400'
    );
  });
  it('a product-level adjust re-syncs the default warehouse shadow inside the same section', () => {
    const r = withWh();
    r.op('setWarehouseStock', { warehouseId: 'w2', productId: 'p1', quantity: 4 });
    r.op('adjustProduct', { productId: 'p1', quantity: 6, type: 'manual_add' });
    const sum = r.q('SELECT SUM(quantity) AS s FROM warehouse_stock WHERE product_id = ?', 'p1')[0]
      .s;
    expect(sum).toBe(inv(r, 'p1'));
  });
});

describe('reconcile deficit (WAREHOUSE-NEG-1)', () => {
  const quantities = (r: ReturnType<typeof rig>, variant: string | null = null) =>
    r.q(
      `SELECT warehouse_id AS w, quantity AS q FROM warehouse_stock WHERE product_id = ? AND ${variant ? 'variant_id = ?' : 'variant_id IS NULL'} ORDER BY warehouse_id`,
      ...(variant ? ['pv', variant] : ['p1'])
    );
  function withThree() {
    const r = rig();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default, priority) VALUES ('w1', 's1', 'Main', 'MAIN', 1, 0), ('w2', 's1', 'Second', 'SEC', 0, 5), ('w3', 's1', 'Third', 'THI', 0, 9)`
    );
    return r;
  }
  it('a count below the shadow spreads the deficit default-first and never goes negative', () => {
    const r = withThree();
    r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 2 });
    r.op('setWarehouseStock', { warehouseId: 'w2', productId: 'p1', quantity: 4 });
    r.op('setWarehouseStock', { warehouseId: 'w3', productId: 'p1', quantity: 10 });
    r.op('setProduct', { productId: 'p1', quantity: 5 });
    // deficit 11: default 2 -> 0, then priority desc: w3 9 of its 10 -> 1, w2 untouched
    expect(quantities(r)).toEqual([
      { w: 'w1', q: 0 },
      { w: 'w2', q: 4 },
      { w: 'w3', q: 1 },
    ]);
    expect(inv(r, 'p1')).toBe(5);
  });
});

describe('idempotency and atomicity', () => {
  it('a replayed key returns the first result without a second write; another payload is refused', () => {
    const r = rig();
    const a = { productId: 'p1', quantity: -1, type: 'sale' };
    const first = r.op('adjustProduct', a, 'order-1:p1:sale');
    const again = r.op('adjustProduct', a, 'order-1:p1:sale');
    expect(again).toEqual(first);
    expect(inv(r, 'p1')).toBe(9);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(1);
    expect(() => r.op('adjustProduct', { ...a, quantity: -2 }, 'order-1:p1:sale')).toThrow(
      /key used for another/
    );
  });
  it('a failing operation leaves no marker and no row, so the retry runs', () => {
    const r = rig();
    expect(r.code('adjustProduct', { productId: 'p1', quantity: -99, type: 'sale' })).toBe(
      'INSUFFICIENT_STOCK/400'
    );
    expect(() =>
      r.op('adjustProduct', { productId: 'p1', quantity: -99, type: 'sale' }, 'retry-key-1')
    ).toThrow();
    expect(r.q('SELECT count(*) AS n FROM _stock_ops')[0].n).toBe(0);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(0);
  });
  it('refuses an unknown operation and a malformed key', () => {
    const r = rig();
    expect(r.code('dropEverything', {})).toBe('STOCK_OP_NOT_ALLOWED/400');
    expect(() =>
      r.op('adjustProduct', { productId: 'p1', quantity: 1, type: 'sale' }, 'x')
    ).toThrow(/key/);
  });
});

describe('reconcileWarehouseSku / reconcileWarehouseAll (Ruling CF-JOBS-4)', () => {
  function drifted() {
    const r = rig();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w1', 's1', 'Main', 'MAIN', 1), ('w2', 's1', 'Second', 'SEC', 0)`
    );
    r.op('setWarehouseStock', { warehouseId: 'w1', productId: 'p1', quantity: 6 });
    r.op('setWarehouseStock', { warehouseId: 'w2', productId: 'p1', quantity: 4 });
    // the aggregate moved without the shadow (order placement does this): 10 -> 7
    r.raw.exec(`UPDATE products SET inventory = 7 WHERE id = 'p1'`);
    return r;
  }
  const sum = (r: ReturnType<typeof rig>) =>
    r.q(`SELECT COALESCE(SUM(quantity),0) s FROM warehouse_stock WHERE product_id = 'p1'`)[0].s;

  it('one SKU: the shadow returns to the aggregate, and a second call is a no-op', () => {
    const r = drifted();
    expect(r.op('reconcileWarehouseSku', { productId: 'p1' })).toMatchObject({ reconciled: true });
    expect(sum(r)).toBe(7);
    expect(r.op('reconcileWarehouseSku', { productId: 'p1' })).toMatchObject({ reconciled: false });
  });

  it('the sweep reconciles every drifted SKU in pages and reports the rest', () => {
    const r = drifted();
    const a = r.op('reconcileWarehouseAll', { limit: 500 });
    expect(a).toMatchObject({ skusReconciled: 1, skusFailed: 0, more: false });
    expect(sum(r)).toBe(7);
    expect(r.op('reconcileWarehouseAll', {})).toMatchObject({ skusReconciled: 0 });
  });

  it('a store with no warehouse is a no-op', () => {
    const r = rig();
    expect(r.op('reconcileWarehouseSku', { productId: 'p1' })).toMatchObject({ reconciled: false });
    expect(r.op('reconcileWarehouseAll', {})).toMatchObject({ skusReconciled: 0, more: false });
  });
});

describe('reconcileWarehouseAll: stocked items that have no warehouse row yet (row 437)', () => {
  /** One active warehouse. v1 has a row (3 units), v2 (4) and p1 (10) have none; v3 is switched off and holds 5. */
  function oneWarehouse() {
    const r = rig();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w1', 's1', 'Main', 'MAIN', 1);
       INSERT INTO product_variants (id, product_id, title, price, inventory, is_active) VALUES ('v3', 'pv', 'XL', 100, 5, 0)`
    );
    upsertWarehouseStock(r.db, {
      storeId: S,
      warehouseId: 'w1',
      productId: 'pv',
      variantId: 'v1',
      mode: 'set',
      value: 3,
    });
    return r;
  }
  const rows = (r: ReturnType<typeof rig>) =>
    r.q(
      `SELECT product_id AS p, variant_id AS v, warehouse_id AS w, quantity AS q FROM warehouse_stock
        ORDER BY product_id, COALESCE(variant_id, ''), warehouse_id`
    );
  const sellable = (r: ReturnType<typeof rig>) => [
    r.q('SELECT id, inventory FROM products ORDER BY id'),
    r.q('SELECT id, inventory FROM product_variants ORDER BY id'),
  ];

  it('adds the missing sizes and products, not switched-off or deleted ones, and twice changes nothing', () => {
    const r = oneWarehouse();
    const before = sellable(r);
    expect(r.op('reconcileWarehouseAll', {})).toMatchObject({
      skusReconciled: 2,
      skusFailed: 0,
      more: false,
    });
    expect(rows(r)).toEqual([
      { p: 'p1', v: null, w: 'w1', q: 10 },
      { p: 'pv', v: 'v1', w: 'w1', q: 3 },
      { p: 'pv', v: 'v2', w: 'w1', q: 4 },
    ]);
    expect(r.op('reconcileWarehouseAll', {})).toMatchObject({ skusReconciled: 0 });
    expect(sellable(r)).toEqual(before);
  });

  it('pages over rows and missing items together', () => {
    const r = oneWarehouse();
    let afterKey: string | null = null;
    let added = 0;
    for (let page = 0; page < 10; page++) {
      const out: { skusReconciled: number; more: boolean; nextKey: string | null } = r.op(
        'reconcileWarehouseAll',
        { limit: 1, afterKey }
      );
      added += out.skusReconciled;
      if (!out.more) break;
      afterKey = out.nextKey;
    }
    expect(added).toBe(2);
    expect(rows(r)).toHaveLength(3);
  });

  it('an old row of an item that now has stock 0 goes to 0', () => {
    const r = oneWarehouse();
    upsertWarehouseStock(r.db, {
      storeId: S,
      warehouseId: 'w1',
      productId: 'p1',
      variantId: null,
      mode: 'set',
      value: 21,
    });
    r.raw.exec(`UPDATE products SET inventory = 0 WHERE id = 'p1'`);
    r.op('reconcileWarehouseAll', {});
    expect(rows(r)[0]).toEqual({ p: 'p1', v: null, w: 'w1', q: 0 });
    expect(inv(r, 'p1')).toBe(0);
  });

  it('a row left on the product itself, from before it had sizes, goes to 0', () => {
    const r = oneWarehouse();
    r.raw.exec(`UPDATE products SET inventory = 21 WHERE id = 'pv'`);
    upsertWarehouseStock(r.db, {
      storeId: S,
      warehouseId: 'w1',
      productId: 'pv',
      variantId: null,
      mode: 'set',
      value: 21,
    });
    r.op('reconcileWarehouseAll', {});
    r.op('reconcileWarehouseAll', {});
    expect(rows(r).find(x => x.p === 'pv' && x.v === null)?.q).toBe(0);
    expect(inv(r, 'pv')).toBe(21);
    // the old number stays readable, once, and moves no stock
    expect(
      r.q(
        `SELECT quantity, previous_stock, new_stock FROM inventory_history WHERE reference = 'warehouse-leftover'`
      )
    ).toEqual([{ quantity: 0, previous_stock: 21, new_stock: 21 }]);
  });

  it('with two active warehouses nothing is added: nobody knows where the units are', () => {
    const r = oneWarehouse();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w2', 's1', 'Second', 'SEC', 0)`
    );
    expect(r.op('reconcileWarehouseAll', {})).toMatchObject({ skusReconciled: 0 });
    expect(rows(r)).toHaveLength(1);
  });

  it('with two active warehouses a row on a product with sizes is left as it was', () => {
    const r = oneWarehouse();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default) VALUES ('w2', 's1', 'Second', 'SEC', 0);
       UPDATE products SET inventory = 21 WHERE id = 'pv'`
    );
    upsertWarehouseStock(r.db, {
      storeId: S,
      warehouseId: 'w2',
      productId: 'pv',
      variantId: null,
      mode: 'set',
      value: 21,
    });
    r.op('reconcileWarehouseAll', {});
    expect(rows(r).find(x => x.p === 'pv' && x.v === null)?.q).toBe(21);
  });

  it('a switched-off warehouse does not count: the one active warehouse takes the rows', () => {
    const r = oneWarehouse();
    r.raw.exec(
      `INSERT INTO warehouses (id, store_id, name, code, is_default, is_active) VALUES ('w0', 's1', 'Old', 'OLD', 0, 0)`
    );
    r.op('reconcileWarehouseAll', {});
    expect(rows(r).map(x => x.w)).toEqual(['w1', 'w1', 'w1']);
  });
});
