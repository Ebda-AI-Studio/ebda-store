// INFRA-CF-1 R7 (Ruling CF-R7-1): the accounting and scan stock flows on the real DO schema (node:sqlite).
import { describe, expect, it } from 'vitest';
import { codVoidedStatementLine } from '@ebda/shared';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureStockOpsSchema, runStockOp, STOCK_OP_NAMES } from '../src/do/stock-ops';
import { BOOKS_OPS } from '../src/do/stock-books';
import { MoneyError } from '../src/do/sync-sql';

function rig() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureStockOpsSchema(db);
  raw.exec(`
    INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('s1', 1);
    INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES
      ('a1200', 's1', '1200', 'Inventory', 'asset', 1), ('a3000', 's1', '3000', 'Equity', 'equity', 1),
      ('a2000', 's1', '2000', 'AP', 'liability', 1);
    INSERT INTO suppliers (id, store_id, name) VALUES ('sup1', 's1', 'Sup');
    INSERT INTO products (id, store_id, name, slug, price, inventory, cost_price, status) VALUES
      ('p1', 's1', 'Plain', 'plain', 1000, 10, 100, 'active'),
      ('pv', 's1', 'Shirt', 'shirt', 0, 0, 50, 'active'),
      ('px', 'other', 'Foreign', 'foreign', 1, 5, 10, 'active');
    INSERT INTO product_variants (id, product_id, title, price, inventory, cost_price) VALUES ('v1', 'pv', 'M', 100, 3, 60), ('v2', 'pv', 'L', 100, 4, NULL);
  `);
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  const op = (name: string, args: Record<string, unknown>, key?: string) =>
    runStockOp(db, 's1', name, args, key) as any;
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
const vinv = (r: ReturnType<typeof rig>, id: string) =>
  r.q('SELECT inventory FROM product_variants WHERE id = ?', id)[0].inventory as number;

it('the op name list equals the implemented books ops', () => {
  for (const n of Object.keys(BOOKS_OPS)) expect(STOCK_OP_NAMES).toContain(n);
});

describe('stock adjustments', () => {
  it('STORE-QA-59: refuses a product-only line for a product with variants, and a variant line moves the variant stock', () => {
    const r = rig();
    expect(
      r.code('createStockAdjustment', {
        type: 'cycle_count',
        items: [{ productId: 'pv', newQty: 18 }],
      })
    ).toBe('VARIANT_REQUIRED/422');
    const d = r.op('createStockAdjustment', {
      type: 'cycle_count',
      items: [{ productId: 'pv', variantId: 'v1', newQty: 9 }],
    });
    r.op('postStockAdjustment', { id: d.id });
    expect(vinv(r, 'v1')).toBe(9);
    expect(vinv(r, 'v2')).toBe(4);
  });

  it('creates a numbered draft with the snapshot, posts once, refuses a foreign id and a second post', () => {
    const r = rig();
    expect(
      r.code('createStockAdjustment', {
        type: 'damage',
        items: [{ productId: 'px', newQty: 1 }],
      })
    ).toBe('NOT_FOUND/404');
    const d = r.op('createStockAdjustment', {
      type: 'damage',
      reason: 'broken',
      items: [
        { productId: 'p1', newQty: 7 },
        { productId: 'pv', variantId: 'v1', newQty: 5 },
      ],
    });
    expect(d.adjustmentNumber).toMatch(/^ADJ-\d{4}-000001$/);
    expect(r.q('SELECT total_value_impact AS t FROM stock_adjustments')[0].t).toBe(
      -3 * 100 + 2 * 60
    );
    expect(inv(r, 'p1')).toBe(10); // a draft moves nothing
    r.op('postStockAdjustment', { id: d.id, postedBy: 'u1' });
    expect(inv(r, 'p1')).toBe(7);
    expect(vinv(r, 'v1')).toBe(5);
    expect(
      r.q(
        'SELECT type, quantity, previous_stock, new_stock, reference FROM inventory_history ORDER BY rowid'
      )
    ).toEqual([
      {
        type: 'damage',
        quantity: -3,
        previous_stock: 10,
        new_stock: 7,
        reference: d.adjustmentNumber,
      },
      {
        type: 'damage',
        quantity: 2,
        previous_stock: 3,
        new_stock: 5,
        reference: d.adjustmentNumber,
      },
    ]);
    expect(r.code('postStockAdjustment', { id: d.id })).toBe('ALREADY_POSTED/409');
    expect(inv(r, 'p1')).toBe(7);
    expect(r.code('postStockAdjustment', { id: 'nope' })).toBe('NOT_FOUND/404');
  });

  it('a CSV import key is unique per store: the second create is refused and nothing is written', () => {
    const r = rig();
    r.op('createStockAdjustment', {
      type: 'cycle_count',
      importKey: 'imp-1',
      items: [{ productId: 'p1', newQty: 4 }],
    });
    expect(
      r.code('createStockAdjustment', {
        type: 'cycle_count',
        importKey: 'imp-1',
        items: [{ productId: 'p1', newQty: 4 }],
      })
    ).toBe('IMPORT_KEY_EXISTS/409');
    expect(r.q('SELECT count(*) AS n FROM stock_adjustments')[0].n).toBe(1);
    // the number sequence did not move for the refused create
    expect(r.q("SELECT next FROM sequences WHERE kind = 'adjustment'")[0].next).toBe(2);
  });

  it('a post that fails midway rolls the claim back (a product that left the store)', () => {
    const r = rig();
    const d = r.op('createStockAdjustment', {
      type: 'found',
      items: [
        { productId: 'pv', variantId: 'v1', newQty: 9 },
        { productId: 'p1', newQty: 9 },
      ],
    });
    r.raw.exec("UPDATE products SET store_id = 'other' WHERE id = 'p1'");
    expect(r.code('postStockAdjustment', { id: d.id })).toBe('NOT_FOUND/404');
    expect(r.q('SELECT status FROM stock_adjustments')[0].status).toBe('draft');
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(0);
  });
});

describe('stale snapshots never overwrite live stock (Ruling INV-AUDIT-1)', () => {
  const sell = (r: ReturnType<typeof rig>, qty: number) =>
    r.raw.exec(`UPDATE products SET inventory = inventory - ${qty} WHERE id = 'p1'`);

  it('a draft adjustment posts its delta onto live stock, so units sold since the draft stay sold', () => {
    const r = rig();
    const d = r.op('createStockAdjustment', {
      type: 'damage',
      items: [{ productId: 'p1', newQty: 7 }], // 10 -> 7: two units are damaged... three, delta -3
    });
    sell(r, 3); // live 7 while the draft sits open
    r.op('postStockAdjustment', { id: d.id, postedBy: 'u1' });
    expect(inv(r, 'p1')).toBe(4);
    const h = r.q('SELECT previous_stock, new_stock, quantity FROM inventory_history')[0];
    expect(h).toMatchObject({ previous_stock: 7, new_stock: 4, quantity: -3 }); // the ledger tells the live truth
  });

  it('refuses with a conflict (draft kept) when the delta would take live stock below zero', () => {
    const r = rig();
    const d = r.op('createStockAdjustment', {
      type: 'damage',
      items: [{ productId: 'p1', newQty: 2 }],
    });
    sell(r, 9); // live 1, delta -8
    expect(r.code('postStockAdjustment', { id: d.id })).toBe('STALE_SNAPSHOT/409');
    expect(inv(r, 'p1')).toBe(1);
    expect(r.q('SELECT status FROM stock_adjustments')[0].status).toBe('draft');
  });

  it('a cycle count reconciles variance = counted - system at scan time as a delta, sales since the scan survive', () => {
    const r = rig();
    const s = r.op('openCountSession', { createdBy: 'u1' });
    r.op('submitCountLine', { sessionId: s.id, productId: 'p1', countedQty: 9 }); // system 10, variance -1
    sell(r, 3); // live 7 by the time the merchant reconciles
    r.op('closeCountSession', { sessionId: s.id });
    r.op('reconcileCountSession', { sessionId: s.id, reconciledBy: 'u1' });
    expect(inv(r, 'p1')).toBe(6);
    expect(
      r.q('SELECT previous_stock, new_stock, quantity FROM inventory_history')[0]
    ).toMatchObject({
      previous_stock: 7,
      new_stock: 6,
      quantity: -1,
    });
  });
});

describe('purchase orders', () => {
  const line = (o: Record<string, unknown> = {}) => ({
    productId: 'p1',
    qty: 10,
    unitCost: 200,
    ...o,
  });

  it('drafts with ownership and the variant rules; receives with a weighted-average cost; partial then complete', () => {
    const r = rig();
    expect(
      r.code('createPurchaseOrder', { supplierId: 'sup1', items: [line({ productId: 'px' })] })
    ).toBe('NOT_FOUND/404');
    expect(r.code('createPurchaseOrder', { supplierId: 'nope', items: [line()] })).toBe(
      'NOT_FOUND/404'
    );
    expect(
      r.code('createPurchaseOrder', { supplierId: 'sup1', items: [line({ productId: 'pv' })] })
    ).toBe('VARIANT_REQUIRED/400');
    expect(
      r.code('createPurchaseOrder', { supplierId: 'sup1', items: [line({ variantId: 'v1' })] })
    ).toBe('VARIANT_PRODUCT_MISMATCH/400');
    const po = r.op('createPurchaseOrder', { supplierId: 'sup1', items: [line()] });
    expect(po.poNumber).toMatch(/^PO-\d{4}-000001$/);
    const item = r.q('SELECT id FROM purchase_order_items')[0].id;
    expect(
      r.code('receivePurchaseOrder', {
        poId: po.id,
        receipts: [{ poItemId: item, qtyReceived: 11 }],
      })
    ).toBe('RECEIVE_EXCEEDS_QTY/400');
    const out = r.op('receivePurchaseOrder', {
      poId: po.id,
      receipts: [{ poItemId: item, qtyReceived: 4 }],
    });
    expect(out.status).toBe('partial');
    // WAC: (10*100 + 4*200) / 14 = 128.57 -> 129
    expect(inv(r, 'p1')).toBe(14);
    expect(r.q('SELECT cost_price FROM products WHERE id = ?', 'p1')[0].cost_price).toBe(129);
    expect(
      r.q('SELECT type, quantity, previous_stock, new_stock FROM inventory_history')[0]
    ).toEqual({
      type: 'transfer_in',
      quantity: 4,
      previous_stock: 10,
      new_stock: 14,
    });
    expect(
      r.op('receivePurchaseOrder', { poId: po.id, receipts: [{ poItemId: item, qtyReceived: 6 }] })
        .status
    ).toBe('received');
    expect(inv(r, 'p1')).toBe(20);
    expect(r.code('receivePurchaseOrder', { poId: po.id, receipts: [] })).toBe(
      'PO_NOT_RECEIVABLE/409'
    );
    expect(r.code('cancelPurchaseOrder', { id: po.id })).toBe('PO_ALREADY_RECEIVED/409');
  });

  it('a variant line lands stock and cost on the variant; the parent keeps no stock', () => {
    const r = rig();
    const po = r.op('createPurchaseOrder', {
      supplierId: 'sup1',
      items: [{ productId: 'pv', variantId: 'v1', qty: 3, unitCost: 120 }],
    });
    const item = r.q('SELECT id FROM purchase_order_items')[0].id;
    r.op('receivePurchaseOrder', { poId: po.id, receipts: [{ poItemId: item, qtyReceived: 3 }] });
    expect(vinv(r, 'v1')).toBe(6);
    expect(r.q('SELECT cost_price FROM product_variants WHERE id = ?', 'v1')[0].cost_price).toBe(
      90
    );
    expect(inv(r, 'pv')).toBe(0);
    // history: previous = sum of ACTIVE variants before (3 + 4)
    expect(r.q('SELECT previous_stock, new_stock FROM inventory_history')[0]).toEqual({
      previous_stock: 7,
      new_stock: 10,
    });
  });

  it('clears the oldest backorder first, heals the stock debt and flips the order item out of deferred', () => {
    const r = rig();
    r.raw.exec(`
      UPDATE products SET inventory = -3 WHERE id = 'p1';
      INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address) VALUES ('o1','s1','1',1,1,'{}','{}');
      INSERT INTO order_items (id, order_id, product_id, product_name, price, quantity, total, cost_price, cost_price_deferred) VALUES
        ('oi1','o1','p1','Plain',100,2,200,150,1), ('oi2','o1','p1','Plain',100,5,500,150,1);
      INSERT INTO backorder_lines (id, store_id, order_item_id, product_id, qty, created_at) VALUES
        ('b1','s1','oi1','p1',2,1000), ('b2','s1','oi2','p1',5,2000);
    `);
    const po = r.op('createPurchaseOrder', {
      supplierId: 'sup1',
      items: [{ productId: 'p1', qty: 4, unitCost: 250 }],
    });
    const item = r.q('SELECT id FROM purchase_order_items')[0].id;
    const out = r.op('receivePurchaseOrder', {
      poId: po.id,
      receipts: [{ poItemId: item, qtyReceived: 4 }],
    });
    // 4 units: b1 takes 2 (oldest, fully), b2 takes 2 of 5 -> nothing is left for the shelf
    expect(out.clearedBackorders).toEqual([
      {
        fillId: expect.any(String),
        backorderLineId: 'b1',
        orderItemId: 'oi1',
        qty: 2,
        actualUnitCost: 250,
        estimateUnitCost: 150,
        variance: 200,
      },
      {
        fillId: expect.any(String),
        backorderLineId: 'b2',
        orderItemId: 'oi2',
        qty: 2,
        actualUnitCost: 250,
        estimateUnitCost: 150,
        variance: 200,
      },
    ]);
    // row 3903: each fill is kept, so the books can still be posted when the event is lost
    expect(
      r.q(
        'SELECT id, backorder_line_id, po_id, po_item_id, qty, unit_cost, estimate_unit_cost FROM backorder_fills ORDER BY backorder_line_id'
      )
    ).toEqual(
      out.clearedBackorders.map((c: { fillId: string; backorderLineId: string }) => ({
        id: c.fillId,
        backorder_line_id: c.backorderLineId,
        po_id: po.id,
        po_item_id: item,
        qty: 2,
        unit_cost: 250,
        estimate_unit_cost: 150,
      }))
    );
    expect(
      r.q(
        'SELECT id, qty_fulfilled, fulfilled_at IS NOT NULL AS done FROM backorder_lines ORDER BY id'
      )
    ).toEqual([
      { id: 'b1', qty_fulfilled: 2, done: 1 },
      { id: 'b2', qty_fulfilled: 2, done: 0 },
    ]);
    expect(r.q('SELECT id, cost_price_deferred AS d FROM order_items ORDER BY id')).toEqual([
      { id: 'oi1', d: 0 },
      { id: 'oi2', d: 1 },
    ]);
    // the debt of -3 heals by 2 + 2 but never above 0: -3 -> -1 -> 0
    expect(inv(r, 'p1')).toBe(0);
    expect(
      r.q(
        "SELECT type, quantity, previous_stock, new_stock FROM inventory_history WHERE type = 'return_stock' ORDER BY rowid"
      )
    ).toEqual([
      { type: 'return_stock', quantity: 2, previous_stock: -3, new_stock: -1 },
      { type: 'return_stock', quantity: 1, previous_stock: -1, new_stock: 0 },
    ]);
  });
});

describe('opening balance and chart seed', () => {
  it('posts one journal DR inventory / CR equity, once', () => {
    const r = rig();
    const first = r.op('openingBalance', {});
    // p1: 10*100; v1: 3*60; v2: 4*(null -> parent 50) = 1000 + 180 + 200
    expect(first).toEqual({ posted: true, total: 1380, skus: 3 });
    expect(r.op('openingBalance', {}).posted).toBe(false);
    expect(
      r.q("SELECT count(*) AS n FROM journal_entries WHERE source = 'opening_balance'")[0].n
    ).toBe(1);
    expect(r.q('SELECT debit, credit FROM journal_lines ORDER BY debit DESC')).toEqual([
      { debit: 1380, credit: 0 },
      { debit: 0, credit: 1380 },
    ]);
  });

  it('seedCoa adds only the missing system accounts', () => {
    const r = rig();
    const out = r.op('seedCoa', {
      accounts: [
        { code: '1200', nameEn: 'Inventory', type: 'asset' },
        { code: '1000', nameEn: 'Cash', type: 'asset' },
      ],
    });
    expect(out.created).toBe(1);
    expect(r.q("SELECT count(*) AS n FROM accounts WHERE code = '1000'")[0].n).toBe(1);
  });
});

describe('scan flows', () => {
  it('receiveVariant moves the variant and records history; a foreign variant is 404', () => {
    const r = rig();
    const out = r.op('receiveVariant', {
      productId: 'pv',
      variantId: 'v1',
      quantity: 5,
      userId: 'u1',
    });
    expect(out).toMatchObject({ previousInventory: 3, newInventory: 8 });
    expect(r.q('SELECT reason, type FROM inventory_history')[0]).toEqual({
      reason: 'barcode_receive',
      type: 'manual_add',
    });
    expect(r.code('receiveVariant', { productId: 'p1', variantId: 'v1', quantity: 1 })).toBe(
      'VARIANT_NOT_FOUND/404'
    );
  });

  it('a count session: lines upsert, close, reconcile creates and posts the cycle_count adjustment', () => {
    const r = rig();
    const s = r.op('openCountSession', { createdBy: 'u1' });
    r.op('submitCountLine', { sessionId: s.id, productId: 'p1', countedQty: 8 });
    const again = r.op('submitCountLine', { sessionId: s.id, productId: 'p1', countedQty: 6 });
    expect(again).toMatchObject({ systemQty: 10, variance: -4 });
    r.op('submitCountLine', { sessionId: s.id, productId: 'pv', variantId: 'v1', countedQty: 3 });
    expect(r.q('SELECT count(*) AS n FROM count_lines')[0].n).toBe(2);
    expect(r.code('reconcileCountSession', { sessionId: s.id })).toBe('SESSION_NOT_FOUND/404');
    r.op('closeCountSession', { sessionId: s.id });
    expect(r.code('submitCountLine', { sessionId: s.id, productId: 'p1', countedQty: 1 })).toBe(
      'SESSION_NOT_FOUND/404'
    );
    expect(r.code('closeCountSession', { sessionId: s.id })).toBe('SESSION_NOT_OPEN/409');
    const out = r.op('reconcileCountSession', { sessionId: s.id, reconciledBy: 'u1' });
    expect(out).toMatchObject({ linesReconciled: 1, zeroVarianceLines: 1 });
    expect(inv(r, 'p1')).toBe(6);
    expect(r.q('SELECT status, adjustment_id FROM count_sessions')[0].status).toBe('reconciled');
    expect(r.q('SELECT status FROM stock_adjustments')[0].status).toBe('posted');
  });
});

describe('count reconcile applies the variance as a delta (NZ-COUNT-DELTA-1)', () => {
  it('a sale that lands mid-count is preserved: stock 10, count 8, sale of 3 -> 5', () => {
    const r = rig();
    const s = r.op('openCountSession', { createdBy: 'u1' });
    expect(inv(r, 'p1')).toBe(10);
    r.op('submitCountLine', { sessionId: s.id, productId: 'p1', countedQty: 8 });
    r.q('UPDATE products SET inventory = inventory - 3 WHERE id = ?', 'p1');
    r.op('closeCountSession', { sessionId: s.id });
    r.op('reconcileCountSession', { sessionId: s.id, reconciledBy: 'u1' });
    expect(inv(r, 'p1')).toBe(5); // absolute 8 would be wrong: it returns the 3 sold units
  });

  it('refuses, never goes below zero, when the sale already took more than the variance leaves', () => {
    const r = rig();
    const s = r.op('openCountSession', { createdBy: 'u1' });
    r.op('submitCountLine', { sessionId: s.id, productId: 'p1', countedQty: 4 }); // variance -6
    r.q('UPDATE products SET inventory = 2 WHERE id = ?', 'p1');
    r.op('closeCountSession', { sessionId: s.id });
    // main refuses (the count must be redone on the live quantity) instead of flooring: stock and session stay untouched
    expect(r.code('reconcileCountSession', { sessionId: s.id })).toMatch(/\/409$/);
    expect(inv(r, 'p1')).toBe(2);
    expect(r.q('SELECT status FROM count_sessions')[0].status).toBe('closed');
  });
});

describe('bulk inventory', () => {
  it('sets or adjusts simple products only, floored at 0, and writes one movement row per change with actor and reason (INV-AUDIT-3)', () => {
    const r = rig();
    expect(
      r.op('bulkSetInventory', {
        productIds: ['p1', 'pv', 'px'],
        mode: 'adjust',
        value: -50,
        userId: 'u1',
        reason: 'clearance',
      })
    ).toEqual({
      updated: 1,
    });
    expect(inv(r, 'p1')).toBe(0);
    r.op('bulkSetInventory', { productIds: ['p1'], mode: 'set', value: 12.4 });
    expect(inv(r, 'p1')).toBe(12);
    expect(inv(r, 'px')).toBe(5);
    r.op('bulkSetInventory', { productIds: ['p1'], mode: 'set', value: 12 }); // unchanged: no row
    const rows = r.q('SELECT * FROM inventory_history ORDER BY rowid');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      product_id: 'p1',
      quantity: -10,
      previous_stock: 10,
      new_stock: 0,
      reason: 'clearance',
      created_by: 'u1',
    });
    expect(rows[1]).toMatchObject({ quantity: 12, previous_stock: 0, new_stock: 12 });
  });
});

describe('bulk inventory with `expected` (a product without sizes saved from the page)', () => {
  it('writes the typed stock only while the stock still is the seen one; a sale in between is a conflict with the live number', () => {
    const r = rig();
    r.q('UPDATE products SET inventory = 8 WHERE id = ?', 'p1'); // seen 10, two sold
    const before = r.q('SELECT count(*) AS n FROM inventory_history')[0].n;
    expect(
      r.op('bulkSetInventory', { productIds: ['p1'], mode: 'set', value: 15, expected: 10 })
    ).toEqual({ updated: 0, conflicts: [{ productId: 'p1', current: 8 }] });
    expect(inv(r, 'p1')).toBe(8);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(before);
    // seen 8: written, one row
    expect(
      r.op('bulkSetInventory', { productIds: ['p1'], mode: 'set', value: 15, expected: 8 })
    ).toEqual({ updated: 1, conflicts: [] });
    expect(inv(r, 'p1')).toBe(15);
  });

  it('the same save twice: the second finds the typed number already there and writes nothing', () => {
    const r = rig();
    const save = () =>
      r.op('bulkSetInventory', { productIds: ['p1'], mode: 'set', value: 15, expected: 10 });
    save();
    const rows = r.q('SELECT count(*) AS n FROM inventory_history')[0].n;
    expect(save()).toEqual({ updated: 1, conflicts: [] });
    expect(inv(r, 'p1')).toBe(15);
    expect(r.q('SELECT count(*) AS n FROM inventory_history')[0].n).toBe(rows);
  });
});

describe('COD settlement import (Ruling CF-R7-2)', () => {
  function withShipments() {
    const r = rig();
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, subtotal, total, shipping_address, billing_address) VALUES ('o1','s1','1',1,1,'{}','{}'), ('o2','s1','2',1,1,'{}','{}'), ('o3','other','3',1,1,'{}','{}');
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh1','s1','o1','bosta','T1','delivered',5000,'{}','{}'), ('sh2','s1','o2','bosta','T2','delivered',3000,'{}','{}');
    `);
    return r;
  }
  const row = (t: string, ref: string, gross: number, fee = 0) => ({
    trackingNumber: t,
    lineRef: ref,
    grossAmount: gross,
    feeAmount: fee,
    netAmount: gross - fee,
    remittedAt: new Date('2026-10-01T00:00:00Z'),
  });

  it('a line for a DO shipment references it; an unknown tracking stays unmatched (partial match)', () => {
    const r = withShipments();
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: [row('T1', 'L1', 5000, 100), row('T2', 'L2', 1000), row('T9', 'L9', 700)],
    });
    expect(out).toMatchObject({ inserted: 3, duplicates: 0, unmatched: 1 });
    expect(
      r.q('SELECT line_ref, shipment_id, net_amount FROM cod_remittances ORDER BY line_ref')
    ).toEqual([
      { line_ref: 'L1', shipment_id: 'sh1', net_amount: 4900 },
      { line_ref: 'L2', shipment_id: 'sh2', net_amount: 1000 },
      { line_ref: 'L9', shipment_id: null, net_amount: 700 },
    ]);
  });

  it('importing the same file twice books every amount once', () => {
    const r = withShipments();
    const rows = [row('T1', 'L1', 5000), row('T2', 'L2', 3000)];
    expect(r.op('importCodRemittances', { carrier: 'bosta', rows })).toMatchObject({
      inserted: 2,
      duplicates: 0,
    });
    expect(r.op('importCodRemittances', { carrier: 'bosta', rows })).toMatchObject({
      inserted: 0,
      duplicates: 2,
      unmatched: 0,
    });
    expect(r.q('SELECT sum(net_amount) AS s, count(*) AS n FROM cod_remittances')[0]).toEqual({
      s: 8000,
      n: 2,
    });
  });

  it('a late shipment is not matched retroactively by the import; a refused row writes nothing', () => {
    const r = withShipments();
    expect(
      r.code('importCodRemittances', {
        carrier: 'bosta',
        rows: [row('T1', 'L1', 5000), { ...row('T2', 'L2', 3000), netAmount: 1 }],
      })
    ).toBe('BAD_ARGS/400');
    expect(r.q('SELECT count(*) AS n FROM cod_remittances')[0].n).toBe(0);
  });

  it("is scoped to the store: another store's shipment with the same tracking is never matched", () => {
    const r = withShipments();
    r.raw.exec(
      `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('shx','other','o3','bosta','T5','delivered',1,'{}','{}')`
    );
    const out = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T5', 'L5', 1)] });
    expect(out.unmatched).toBe(1);
    expect(r.q('SELECT shipment_id FROM cod_remittances')[0].shipment_id).toBeNull();
  });
});

describe('COD statement marks the order paid (S3-O7)', () => {
  const row = (t: string, ref: string, gross: number, fee = 0) => ({
    trackingNumber: t,
    lineRef: ref,
    grossAmount: gross,
    feeAmount: fee,
    netAmount: gross - fee,
    remittedAt: new Date('2026-10-01T00:00:00Z'),
  });
  function rigCod() {
    const r = rig();
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES
        ('o1','s1','1','delivered','unpaid',5000,5000,'{}','{}'), ('o2','s1','2','delivered','unpaid',3000,3000,'{}','{}'),
        ('o3','s1','3','cancelled','unpaid',2000,2000,'{}','{}'), ('o4','other','4','delivered','unpaid',1000,1000,'{}','{}');
      INSERT INTO payments (id, order_id, provider, status, amount) VALUES
        ('p1','o1','cod','cod_pending',5000), ('p2','o2','cod','cod_pending',3000), ('p3','o3','cod','cod_pending',2000), ('p4','o4','cod','cod_pending',1000);
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh1','s1','o1','bosta','T1','delivered',5000,'{}','{}'), ('sh2','s1','o2','bosta','T2','delivered',3000,'{}','{}'),
        ('sh3','s1','o3','bosta','T3','delivered',2000,'{}','{}'), ('sh4','other','o4','bosta','T4','delivered',1000,'{}','{}');
    `);
    const pay = (o: string) =>
      r.q('SELECT payment_status FROM orders WHERE id = ?', o)[0].payment_status;
    const events = (o: string) =>
      r.q(
        'SELECT to_status, metadata FROM order_events WHERE order_id = ? ORDER BY created_at, rowid',
        o
      );
    return { ...r, pay, events };
  }

  it('a matching delivered COD line pays the order, completes the payment, writes both events with the statement ref', () => {
    const r = rigCod();
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: [row('T1', 'L1', 5000, 100)],
    });
    expect(out.settled).toEqual([{ orderId: 'o1', paymentId: 'p1' }]);
    expect(r.pay('o1')).toBe('paid');
    expect(r.q("SELECT status, paid_at FROM payments WHERE id = 'p1'")[0].status).toBe('completed');
    expect(r.events('o1').map(e => e.to_status)).toEqual(['cod_paid_by_statement']);
    expect(JSON.parse(r.events('o1')[0].metadata).statementRef).toBe('L1');
    expect(r.q("SELECT details FROM payment_events WHERE payment_id = 'p1'")[0].details).toContain(
      '"statementRef":"L1"'
    );
  });

  it('re-importing the same statement changes nothing: no second event, no second payment event, one ledger row', () => {
    const r = rigCod();
    const rows = [row('T1', 'L1', 5000)];
    r.op('importCodRemittances', { carrier: 'bosta', rows });
    const again = r.op('importCodRemittances', { carrier: 'bosta', rows });
    expect(again).toMatchObject({ inserted: 0, duplicates: 1, settled: [], flagged: [] });
    expect(r.events('o1')).toHaveLength(1);
    expect(r.q('SELECT count(*) AS n FROM payment_events')[0].n).toBe(1);
    expect(r.q('SELECT count(*) AS n FROM cod_remittances')[0].n).toBe(1);
  });

  it('a closed order whose customer was already paid back (cash / bank / manual / store credit return, or card) is order_refunded (info); nothing or only part given back still asks', () => {
    const r = rigCod();
    const ord = (id: string, n: string, pay: string) =>
      `('${id}','s1','${n}','refunded','${pay}',2000,2000,'{}','{}')`;
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES
        ${ord('o5', '5', 'paid')}, ${ord('o6', '6', 'paid')}, ${ord('o7', '7', 'paid')}, ${ord('o8', '8', 'paid')},
        ${ord('o9', '9', 'paid')}, ${ord('o10', '10', 'paid')};
      INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, refund_amount, refund_method) VALUES
        ('r5','s1','o5','u1','R-5','return','completed','x',2000,'cash'),
        ('r7','s1','o7','u1','R-7','return','completed','x',2000,'store_credit'),
        ('r8','s1','o8','u1','R-8','return','completed','x',500,'cash'),
        ('r9','s1','o9','u1','R-9','return','completed','x',2000,'bank_transfer');
      INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount) VALUES
        ('p5c','o5','cod','completed',2000,0), ('p6c','o6','cod','completed',2000,0), ('p7c','o7','cod','completed',2000,0),
        ('p8c','o8','cod','completed',2000,0), ('p9c','o9','cod','completed',2000,0), ('p10','o10','paymob','refunded',2000,2000);
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh5','s1','o5','bosta','T5','delivered',2000,'{}','{}'), ('sh6','s1','o6','bosta','T6','delivered',2000,'{}','{}'),
        ('sh7','s1','o7','bosta','T7','delivered',2000,'{}','{}'), ('sh8','s1','o8','bosta','T8','delivered',2000,'{}','{}'),
        ('sh9','s1','o9','bosta','T9','delivered',2000,'{}','{}'), ('sh10','s1','o10','bosta','T10','delivered',2000,'{}','{}');
    `);
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: ['5', '6', '7', '8', '9', '10'].map(n => row(`T${n}`, `L${n}`, 2000)),
    });
    const reasonOf = (id: string) => out.flagged.find((f: any) => f.orderId === id)?.reason;
    expect(reasonOf('o5')).toBe('order_refunded'); // full cash return
    expect(reasonOf('o7')).toBe('order_refunded'); // full store-credit return
    expect(reasonOf('o9')).toBe('order_refunded'); // full bank-transfer return
    expect(reasonOf('o10')).toBe('order_closed'); // prepaid + refunded online, the courier cash is extra: still asks
    expect(reasonOf('o6')).toBe('order_closed'); // nothing given back
    expect(reasonOf('o8')).toBe('order_closed'); // only part given back
    expect(JSON.parse(r.events('o5')[0].metadata).alreadyRefunded).toBe(true);
    expect(JSON.parse(r.events('o6')[0].metadata).alreadyRefunded).toBe(false);
  });

  it('an uncaptured cancelled order whose wallet share was given back is still order_closed (the courier cash was never returned)', () => {
    const r = rigCod();
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, wallet_amount, shipping_address, billing_address) VALUES
        ('o11','s1','11','cancelled','unpaid',2000,2000,500,'{}','{}');
      INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('p11','o11','cod','cod_pending',1500);
      INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, refund_amount, refund_method) VALUES
        ('r11','s1','o11','u1','R-11','return','completed','x',500,'store_credit');
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh11','s1','o11','bosta','T11','delivered',1500,'{}','{}');
    `);
    const out = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T11', 'L11', 1500)] });
    expect(out.flagged).toMatchObject([{ orderId: 'o11', reason: 'order_closed' }]);
    expect(JSON.parse(r.events('o11')[0].metadata).alreadyRefunded).toBe(false);
  });

  it('the courier cash is not counted as captured unless the COD payment captured the order (prepaid + pending COD, or gross above the COD amount) -> order_closed', () => {
    const r = rigCod();
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES
        ('o12','s1','12','refunded','paid',2000,2000,'{}','{}'), ('o13','s1','13','refunded','paid',2000,2000,'{}','{}');
      INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount) VALUES
        ('p12c','o12','cod','cod_pending',2000,0), ('p12m','o12','paymob','refunded',2000,2000),
        ('p13c','o13','cod','completed',1500,0);
      INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, refund_amount, refund_method) VALUES
        ('r13','s1','o13','u1','R-13','return','completed','x',2000,'cash');
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh12','s1','o12','bosta','T12','delivered',2000,'{}','{}'), ('sh13','s1','o13','bosta','T13','delivered',2000,'{}','{}');
    `);
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: [row('T12', 'L12', 2000), row('T13', 'L13', 2000)],
    });
    expect(out.flagged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ orderId: 'o12', reason: 'order_closed' }),
        expect.objectContaining({ orderId: 'o13', reason: 'order_closed' }),
      ])
    );
  });

  it('a COD order whose COD payment was itself refunded is order_refunded; two lines whose sum exceeds the COD amount ask', () => {
    const r = rigCod();
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES
        ('o14','s1','14','refunded','paid',2000,2000,'{}','{}'), ('o15','s1','15','refunded','paid',2000,2000,'{}','{}');
      INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount) VALUES
        ('p14','o14','cod','refunded',2000,2000), ('p15','o15','cod','completed',2000,0);
      INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, refund_amount, refund_method) VALUES
        ('r15','s1','o15','u1','R-15','return','completed','x',2000,'cash');
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh14','s1','o14','bosta','T14','delivered',2000,'{}','{}'), ('sh15','s1','o15','bosta','T15','delivered',2000,'{}','{}');
    `);
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: [row('T14', 'L14', 2000), row('T15', 'L15a', 1200, 10), row('T15', 'L15b', 1200, 20)],
    });
    expect(out.flagged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ orderId: 'o14', reason: 'order_refunded' }),
        expect.objectContaining({ orderId: 'o15', reason: 'order_closed' }),
      ])
    );
    expect(out.flagged.filter((f: any) => f.orderId === 'o14')).toMatchObject([
      { orderId: 'o14', reason: 'order_refunded' },
    ]);
  });

  it('a bank transfer marked by hand is not the courier cash: refunded, it still asks about the cash; not refunded, it is not "paid twice"', () => {
    const r = rigCod();
    r.raw.exec(`
      INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES
        ('o16','s1','16','refunded','paid',2000,2000,'{}','{}'), ('o17','s1','17','cancelled','paid',2000,2000,'{}','{}'),
        ('o18','s1','18','refunded','paid',2000,2000,'{}','{}'), ('o19','s1','19','cancelled','paid',2000,2000,'{}','{}');
      INSERT INTO payments (id, order_id, provider, method, status, amount, refunded_amount) VALUES
        ('p16','o16','cod','bank_transfer','refunded',2000,2000), ('p17','o17','cod','bank_transfer','completed',2000,0),
        ('p18','o18','cod','cash','refunded',2000,2000), ('p19','o19','instapay','instapay','completed',2000,0);
      INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES
        ('sh16','s1','o16','bosta','T16','delivered',2000,'{}','{}'), ('sh17','s1','o17','bosta','T17','delivered',2000,'{}','{}'),
        ('sh18','s1','o18','bosta','T18','delivered',2000,'{}','{}'), ('sh19','s1','o19','bosta','T19','delivered',2000,'{}','{}');
    `);
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: ['16', '17', '18', '19'].map(n => row(`T${n}`, `L${n}`, 2000)),
    });
    const flag = (id: string) => out.flagged.find((f: any) => f.orderId === id);
    // the transfer went back to the customer, the courier's cash did not
    expect(flag('o16').reason).not.toBe('order_refunded');
    expect(codVoidedStatementLine('16', false, flag('o16'))).toContain('Compare what the customer');
    // the transfer may be the courier's own payout of this cash: a check, never "give it back"
    expect(flag('o17')).toMatchObject({ reason: 'order_closed', paidOtherwise: false });
    expect(codVoidedStatementLine('17', false, flag('o17'))).toContain(
      'Check whether the customer'
    );
    // InstaPay is confirmed by the merchant only, so it may be that payout too
    expect(flag('o19')).toMatchObject({ reason: 'order_closed', paidOtherwise: false });
    expect(codVoidedStatementLine('19', false, flag('o19'))).toContain(
      'Check whether the customer'
    );
    // cash marked by hand is the courier's cash
    expect(flag('o18').reason).toBe('order_refunded');
  });

  it('a fee-only line (gross 0) on a cancelled or refunded order is booked but never flagged', () => {
    const r = rigCod();
    r.raw.exec(`UPDATE orders SET status = 'refunded' WHERE id = 'o2'`);
    const out = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: [row('T3', 'L3', 0, 40), row('T2', 'L2', 0, 40)],
    });
    expect(out.flagged).toEqual([]);
    expect(r.events('o3')).toHaveLength(0);
    expect(r.events('o2')).toHaveLength(0);
  });

  it('an amount mismatch is booked in full, flagged on the order, and never paid', () => {
    const r = rigCod();
    const out = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T2', 'L2', 2500)] });
    expect(out).toMatchObject({
      inserted: 1,
      settled: [],
      flagged: [{ orderId: 'o2', reason: 'amount_mismatch' }],
    });
    expect(r.pay('o2')).toBe('unpaid');
    expect(r.q("SELECT status FROM payments WHERE id = 'p2'")[0].status).toBe('cod_pending');
    expect(
      r.q("SELECT gross_amount FROM cod_remittances WHERE line_ref = 'L2'")[0].gross_amount
    ).toBe(2500);
    expect(r.events('o2').map(e => e.to_status)).toEqual(['cod_statement_mismatch']);
  });

  it('a cancelled order is never paid by the statement, but the merchant is told: booked in full, one order event, flagged', () => {
    const r = rigCod();
    const out = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T3', 'L3', 2000)] });
    expect(out).toMatchObject({
      inserted: 1,
      settled: [],
      flagged: [{ orderId: 'o3', reason: 'order_closed' }],
    });
    expect(r.pay('o3')).toBe('unpaid');
    expect(r.q("SELECT status FROM payments WHERE id = 'p3'")[0].status).toBe('cod_pending');
    expect(
      r.q("SELECT gross_amount FROM cod_remittances WHERE line_ref = 'L3'")[0].gross_amount
    ).toBe(2000);
    expect(r.events('o3').map(e => e.to_status)).toEqual(['cod_statement_order_closed']);
    const meta = JSON.parse(r.events('o3')[0].metadata);
    expect(meta).toMatchObject({
      statementRef: 'L3',
      statementGross: 2000,
      orderStatus: 'cancelled',
    });
    // re-importing the same line is a duplicate: no second event, no second flag
    const again = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T3', 'L3', 2000)] });
    expect(again).toMatchObject({ inserted: 0, duplicates: 1, flagged: [] });
    expect(r.events('o3')).toHaveLength(1);
  });

  it("another store's order in the statement is ignored", () => {
    const r = rigCod();
    const out = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T4', 'L4', 1000)] });
    expect(out).toMatchObject({ unmatched: 1, settled: [], flagged: [] });
    expect(r.pay('o4')).toBe('unpaid');
    expect(r.q("SELECT status FROM payments WHERE id = 'p4'")[0].status).toBe('cod_pending');
  });

  it('the same partial file uploaded again with another date is recorded but never pays the order', () => {
    const r = rigCod();
    r.raw.exec(
      "UPDATE payments SET amount = 200 WHERE id = 'p1'; UPDATE shipments SET cod_amount = 200 WHERE id = 'sh1';"
    );
    const day = (d: string) => ({
      ...row('T1', `D-${d}`, 100),
      remittedAt: new Date(`${d}T00:00:00Z`),
    });
    const first = r.op('importCodRemittances', { carrier: 'bosta', rows: [day('2026-10-01')] });
    expect(first.flagged).toEqual([{ orderId: 'o1', reason: 'amount_mismatch' }]);
    const again = r.op('importCodRemittances', { carrier: 'bosta', rows: [day('2026-10-02')] });
    expect(again).toMatchObject({
      inserted: 1,
      settled: [],
      flagged: [{ orderId: 'o1', reason: 'suspected_duplicate' }],
    });
    expect(r.pay('o1')).toBe('unpaid');
    expect(r.q("SELECT status FROM payments WHERE id = 'p1'")[0].status).toBe('cod_pending');
    expect(r.q('SELECT line_ref, source FROM cod_remittances ORDER BY line_ref')).toEqual([
      { line_ref: 'D-2026-10-01', source: 'csv' },
      { line_ref: 'D-2026-10-02', source: 'csv:suspected_duplicate' },
    ]);
    expect(r.events('o1').map(e => e.to_status)).toEqual([
      'cod_statement_mismatch',
      'cod_statement_duplicate',
    ]);
  });

  it('a genuine second half (different amount) still completes the order after a partial line', () => {
    const r = rigCod();
    r.raw.exec(
      "UPDATE payments SET amount = 200 WHERE id = 'p1'; UPDATE shipments SET cod_amount = 200 WHERE id = 'sh1';"
    );
    r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T1', 'A', 100)] });
    const out = r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T1', 'B', 100, 1)] });
    expect(out.settled).toEqual([{ orderId: 'o1', paymentId: 'p1' }]);
    expect(r.pay('o1')).toBe('paid');
  });

  it('a re-upload against an already paid order is recorded but writes no order event', () => {
    const r = rigCod();
    r.op('importCodRemittances', { carrier: 'bosta', rows: [row('T1', 'A', 5000)] });
    expect(r.pay('o1')).toBe('paid');
    const before = r.events('o1').length;
    const again = r.op('importCodRemittances', {
      carrier: 'bosta',
      rows: [{ ...row('T1', 'B', 5000), remittedAt: new Date('2026-10-09T00:00:00Z') }],
    });
    expect(again).toMatchObject({ inserted: 1, settled: [], flagged: [] });
    expect(r.events('o1')).toHaveLength(before);
    expect(r.q("SELECT source FROM cod_remittances WHERE line_ref = 'B'")[0].source).toBe(
      'csv:suspected_duplicate'
    );
  });
});
