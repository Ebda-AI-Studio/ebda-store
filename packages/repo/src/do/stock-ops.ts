import { canonicalJson, fingerprint } from './keyed-op';
import { MoneyError, type SyncSql } from './sync-sql';
import { planDeficit } from './warehouse-deficit';
import { BOOKS_OPS, type BooksOpName } from './stock-books';

/**
 * Stock and inventory on the StoreDO (INFRA-CF-1 PR D2a, Ruling CF-STOCK-1; plan section 4 rows 1, 2, 6).
 *
 * One exported operation per admin stock write. Each runs as ONE `transactionSync` section, so the read, the check and
 * the write cannot be separated by another request (the DO is single threaded): no row lock is needed where Postgres used
 * `FOR UPDATE`. An operation may carry an idempotency key; the first run stores its result under the key IN THE SAME
 * section (`_stock_ops`), a replay returns it without touching a row, and the same key for other arguments is refused.
 *
 * Semantics are the ones of the Postgres services (`InventoryService`, `VariantService.bulkUpdateInventory`,
 * `WarehouseService.setStock/adjustStock/reconcileWarehouseStockToAggregate`): same error codes and statuses, same
 * history rows, same quantities. The one deliberate difference: the warehouse shadow re-sync that the Postgres services
 * run best-effort AFTER commit runs here INSIDE the section, so the aggregate and the shadow move together or not at all.
 */
export type StockOpName =
  | 'adjustProduct'
  | 'setProduct'
  | 'bulkAdjustProducts'
  | 'setVariantInventory'
  | 'setVariantActive'
  | 'setWarehouseStock'
  | 'adjustWarehouseStock'
  | 'reconcileWarehouseSku'
  | 'reconcileWarehouseAll'
  | BooksOpName;

export const STOCK_OP_NAMES: readonly StockOpName[] = [
  'adjustProduct',
  'setProduct',
  'bulkAdjustProducts',
  'setVariantInventory',
  'setVariantActive',
  'setWarehouseStock',
  'adjustWarehouseStock',
  'reconcileWarehouseSku',
  'reconcileWarehouseAll',
  // R7 (CF-R7-1): the accounting + scan flows of stock-books.ts; a test keeps this list EQUAL to BOOKS_OPS (a value import of
  // stock-books at module top would make a circular evaluation order matter)
  'createStockAdjustment',
  'postStockAdjustment',
  'createPurchaseOrder',
  'cancelPurchaseOrder',
  'receivePurchaseOrder',
  'seedCoa',
  'openingBalance',
  'receiveVariant',
  'openCountSession',
  'submitCountLine',
  'closeCountSession',
  'reconcileCountSession',
  'bulkSetInventory',
  'importCodRemittances',
  'repostCodRemittances',
  'codUnappliedReceipts',
  'undoCodImport',
  'sweepCodUnappliedReceipts',
  'pickOrderItem',
  // row 629: card-company payouts (gateway-payouts.ts)
  'importGatewayPayout',
  'undoGatewayPayout',
  'listGatewayPayouts',
  'gatewayPayoutLines',
  'gatewayPayoutTwin',
  'settleGatewayPayoutLine',
  'unsettleGatewayPayoutLine',
];

type HistoryType =
  | 'manual_add'
  | 'manual_remove'
  | 'sale'
  | 'return_stock'
  | 'adjustment'
  | 'damage'
  | 'transfer_in'
  | 'transfer_out'
  | 'initial';
const HISTORY_TYPES: ReadonlySet<string> = new Set([
  'manual_add',
  'manual_remove',
  'sale',
  'return_stock',
  'adjustment',
  'damage',
  'transfer_in',
  'transfer_out',
  'initial',
]);

const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const KEY_TTL_MS = 24 * 60 * 60 * 1000;
const INT4_MAX = 2147483647;

export function ensureStockOpsSchema(db: SyncSql): void {
  db.run(
    'CREATE TABLE IF NOT EXISTS _stock_ops (k TEXT PRIMARY KEY, op TEXT NOT NULL, fp TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL)',
    []
  );
}

const fail = (code: string, message: string, status = 400): never => {
  throw new MoneyError(code, message, status);
};
const str = (v: unknown, what: string): string =>
  typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : fail('BAD_ARGS', what);
const int = (v: unknown, what: string, min = -INT4_MAX, max = INT4_MAX): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fail('BAD_ARGS', what);
const optStr = (v: unknown, what: string, max = 500): string | null =>
  v === undefined || v === null
    ? null
    : typeof v === 'string' && v.length <= max
      ? v
      : fail('BAD_ARGS', what);
const hType = (v: unknown): HistoryType =>
  typeof v === 'string' && HISTORY_TYPES.has(v) ? (v as HistoryType) : fail('BAD_ARGS', 'type');

function history(
  db: SyncSql,
  m: {
    storeId: string;
    productId: string;
    type: HistoryType;
    quantity: number;
    previousStock: number;
    newStock: number;
    reason: string | null;
    reference: string | null;
    createdBy: string | null;
  }
): string {
  const id = crypto.randomUUID();
  db.run(
    'INSERT INTO inventory_history (id, product_id, store_id, type, quantity, previous_stock, new_stock, reason, reference, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      m.productId,
      m.storeId,
      m.type,
      m.quantity,
      m.previousStock,
      m.newStock,
      m.reason,
      m.reference,
      m.createdBy,
    ]
  );
  return id;
}

interface ProductRow {
  id: string;
  name: string;
  inventory: number;
}
const product = (db: SyncSql, storeId: string, productId: string): ProductRow | undefined =>
  db.all(
    'SELECT id, name, inventory FROM products WHERE id = ? AND store_id = ? AND deleted_at IS NULL',
    [productId, storeId]
  )[0] as unknown as ProductRow | undefined;
const variantCount = (db: SyncSql, productId: string): number =>
  db.all('SELECT count(*) AS n FROM product_variants WHERE product_id = ?', [productId])[0]
    .n as number;

/** Warehouse upsert: the base-product row (variant NULL) and a variant row conflict on different unique indexes. */
export function upsertWarehouseStock(
  db: SyncSql,
  a: {
    storeId: string;
    warehouseId: string;
    productId: string;
    variantId: string | null;
    mode: 'set' | 'add' | 'shift';
    value: number;
  }
): number {
  // 'add' floors at 0 (WarehouseService.adjustStock: GREATEST(0, qty + delta)); 'shift' is the reconcile's signed
  // `qty + value` (WAREHOUSE-NEG-1: callers only pass a negative value that the row can cover, so no row goes negative)
  const set =
    a.mode === 'set'
      ? 'excluded.quantity'
      : a.mode === 'add'
        ? 'MAX(0, warehouse_stock.quantity + ?)'
        : 'warehouse_stock.quantity + ?';
  const initial = a.mode === 'add' ? Math.max(0, a.value) : a.value;
  const target =
    a.variantId === null
      ? 'ON CONFLICT (warehouse_id, product_id) WHERE variant_id IS NULL'
      : 'ON CONFLICT (warehouse_id, product_id, variant_id)';
  const rows = db.all(
    `INSERT INTO warehouse_stock (id, warehouse_id, product_id, variant_id, quantity, store_id) VALUES (?, ?, ?, ?, ?, ?) ${target} DO UPDATE SET quantity = ${set}, updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER) RETURNING quantity`,
    [
      crypto.randomUUID(),
      a.warehouseId,
      a.productId,
      a.variantId,
      initial,
      a.storeId,
      ...(a.mode === 'set' ? [] : [a.value]),
    ]
  );
  return rows[0].quantity as number;
}

/** products.inventory / product_variants.inventory := SUM of the warehouse rows (what `syncAggregateInventory` does). */
function syncAggregate(
  db: SyncSql,
  storeId: string,
  productId: string,
  variantId: string | null
): void {
  if (variantId)
    db.run(
      `UPDATE product_variants SET inventory = (SELECT COALESCE(SUM(quantity), 0) FROM warehouse_stock WHERE store_id = ? AND product_id = ? AND variant_id = ?) WHERE id = ? AND product_id = ? AND EXISTS (SELECT 1 FROM products p WHERE p.id = ? AND p.store_id = ?)`,
      [storeId, productId, variantId, variantId, productId, productId, storeId]
    );
  else
    db.run(
      `UPDATE products SET inventory = (SELECT COALESCE(SUM(quantity), 0) FROM warehouse_stock WHERE store_id = ? AND product_id = ? AND variant_id IS NULL) WHERE id = ? AND store_id = ?`,
      [storeId, productId, productId, storeId]
    );
}

/** ONE definition of "a warehouse that may hold stock": active only, best first (priority desc, code asc). Routing and the reconcile default both read it, so an inactive warehouse never receives units. */
interface ActiveWarehouse {
  id: string;
  code: string;
  isDefault: boolean;
}
export function activeWarehouses(db: SyncSql, storeId: string): ActiveWarehouse[] {
  return db
    .all(
      'SELECT id, code, is_default FROM warehouses WHERE store_id = ? AND is_active = 1 ORDER BY priority DESC, code ASC',
      [storeId]
    )
    .map(w => ({ id: w.id as string, code: w.code as string, isDefault: w.is_default === 1 }));
}

/** The store's default warehouse: the flagged default when it is ACTIVE, else the best active one; null when none is active. */
function defaultWarehouse(db: SyncSql, storeId: string): string | null {
  const active = activeWarehouses(db, storeId);
  return (active.find(w => w.isDefault) ?? active[0])?.id ?? null;
}

/** Shift the default warehouse's row so the shadow sums to the aggregate that was just written. */
export function reconcileToAggregate(
  db: SyncSql,
  storeId: string,
  productId: string,
  variantId: string | null
): boolean {
  const wh = defaultWarehouse(db, storeId);
  if (!wh) return false;
  const authoritative = (
    variantId
      ? db.all('SELECT inventory FROM product_variants WHERE id = ?', [variantId])
      : db.all('SELECT inventory FROM products WHERE id = ? AND store_id = ?', [productId, storeId])
  )[0]?.inventory as number | undefined;
  if (authoritative === undefined)
    fail(
      variantId ? 'VARIANT_NOT_FOUND' : 'PRODUCT_NOT_FOUND',
      variantId ? 'Variant not found' : 'Product not found',
      404
    );
  const sum = db.all(
    variantId
      ? 'SELECT COALESCE(SUM(quantity), 0) AS s FROM warehouse_stock WHERE store_id = ? AND product_id = ? AND variant_id = ?'
      : 'SELECT COALESCE(SUM(quantity), 0) AS s FROM warehouse_stock WHERE store_id = ? AND product_id = ? AND variant_id IS NULL',
    variantId ? [storeId, productId, variantId] : [storeId, productId]
  )[0].s as number;
  // A product with sizes holds no stock of its own (inventory-model.md): a row left on it from before goes to 0.
  // Only with one active warehouse, where its sizes' rows are filled in; with more, nothing is moved.
  const staleParentRow =
    !variantId && variantCount(db, productId) > 0 && activeWarehouses(db, storeId).length === 1;
  const stock = staleParentRow ? 0 : (authoritative as number);
  // A negative aggregate is BACKORDER state (a product without variants sold past zero), not a shortfall: the shadow floors at 0
  // and nothing is alerted (the deficit is a real order debt that no warehouse row can cover). Ruling WAREHOUSE-ROUTE-2.
  const diff = Math.max(0, stock) - sum;
  if (diff === 0) return false;
  // the leftover number would be lost: keep it in the stock history. Quantity 0, the sellable stock did not change.
  if (staleParentRow && sum > 0)
    history(db, {
      storeId,
      productId,
      type: 'adjustment',
      quantity: 0,
      previousStock: sum,
      newStock: sum,
      reason: `Warehouse count of ${sum} cleared: left on a product that has sizes`,
      reference: 'warehouse-leftover',
      createdBy: null,
    });
  if (diff > 0) {
    upsertWarehouseStock(db, {
      storeId,
      warehouseId: wh,
      productId,
      variantId,
      mode: 'shift',
      value: diff,
    });
    return true;
  }
  // Deficit (Ruling WAREHOUSE-NEG-1): spread over the SKU's rows, default first, so no row goes negative.
  const rows = db.all(
    `SELECT ws.warehouse_id AS id, ws.quantity AS quantity FROM warehouse_stock ws JOIN warehouses w ON w.id = ws.warehouse_id
     WHERE ws.store_id = ? AND ws.product_id = ? AND ${variantId ? 'ws.variant_id = ?' : 'ws.variant_id IS NULL'}
     ORDER BY (ws.warehouse_id = ?) DESC, w.priority DESC, w.created_at ASC, ws.warehouse_id ASC`,
    variantId ? [storeId, productId, variantId, wh] : [storeId, productId, wh]
  ) as Array<{ id: string; quantity: number }>;
  const { takes, shortfall } = planDeficit(rows, -diff);
  for (const t of takes)
    upsertWarehouseStock(db, {
      storeId,
      warehouseId: t.id,
      productId,
      variantId,
      mode: 'shift',
      value: -t.amount,
    });
  if (shortfall > 0)
    console.error(
      JSON.stringify({
        level: 'error',
        msg: '[Warehouse] reconcile_shortfall: deficit exceeds the warehouse stock; rows floored at 0 (WAREHOUSE-NEG-1)',
        storeId,
        productId,
        variantId,
        aggregate: authoritative,
        shadowSum: sum,
        shortfall,
      })
    );
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------

/** InventoryService.adjustInventory: add `quantity` (signed) to a product's stock and record why. */
function adjustProduct(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const productId = str(a.productId, 'productId');
  const quantity = int(a.quantity, 'quantity');
  const type = hType(a.type);
  const p = product(db, storeId, productId);
  if (!p) return fail('NOT_FOUND', 'Product not found', 404);
  if (variantCount(db, productId) > 0)
    return fail(
      'VARIANT_PRODUCT',
      'This product tracks stock on its variants. Adjust the variant inventory instead.'
    );
  const previousStock = p.inventory;
  const newStock = previousStock + quantity;
  if (newStock < 0) return fail('INSUFFICIENT_STOCK', 'Cannot reduce stock below zero');
  if (newStock > INT4_MAX) return fail('BAD_ARGS', 'stock overflow');
  db.run('UPDATE products SET inventory = ? WHERE id = ? AND store_id = ?', [
    newStock,
    productId,
    storeId,
  ]);
  const historyId = history(db, {
    storeId,
    productId,
    type,
    quantity,
    previousStock,
    newStock,
    reason: optStr(a.reason, 'reason'),
    reference: optStr(a.reference, 'reference'),
    createdBy: optStr(a.userId, 'userId', 128),
  });
  reconcileToAggregate(db, storeId, productId, null);
  return { productId, name: p.name, previousStock, newStock, historyId };
}

/** InventoryService.setInventory: stock count, absolute value. */
function setProduct(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const productId = str(a.productId, 'productId');
  const newStock = int(a.quantity, 'quantity', 0);
  const p = product(db, storeId, productId);
  if (!p) return fail('NOT_FOUND', 'Product not found', 404);
  const previousStock = p.inventory;
  db.run('UPDATE products SET inventory = ? WHERE id = ? AND store_id = ?', [
    newStock,
    productId,
    storeId,
  ]);
  const historyId = history(db, {
    storeId,
    productId,
    type: 'adjustment',
    quantity: newStock - previousStock,
    previousStock,
    newStock,
    reason: optStr(a.reason, 'reason') || 'Inventory count adjustment',
    reference: null,
    createdBy: optStr(a.userId, 'userId', 128),
  });
  reconcileToAggregate(db, storeId, productId, null);
  return { productId, name: p.name, previousStock, newStock, historyId };
}

/** InventoryService.bulkAdjustInventory: a bad row fails alone (planned from the state at the start), the rest apply together. */
function bulkAdjustProducts(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  if (!Array.isArray(a.adjustments) || a.adjustments.length > 500)
    return fail('BAD_ARGS', 'adjustments');
  const userId = optStr(a.userId, 'userId', 128);
  const errors: string[] = [];
  let failed = 0;
  const plans: Array<{
    productId: string;
    name: string;
    previousStock: number;
    newStock: number;
    quantity: number;
    type: HistoryType;
    reason: string | null;
    reference: string | null;
  }> = [];
  const seen = new Map<string, ProductRow & { hasVariants: boolean }>();
  for (const raw of a.adjustments as Array<Record<string, unknown>>) {
    const productId = str(raw.productId, 'productId');
    const quantity = int(raw.quantity, 'quantity');
    const type = hType(raw.type);
    let p = seen.get(productId);
    if (!p) {
      const row = product(db, storeId, productId);
      if (row) {
        p = { ...row, hasVariants: variantCount(db, productId) > 0 };
        seen.set(productId, p);
      }
    }
    if (!p) {
      failed++;
      errors.push(`Product ${productId}: NOT_FOUND`);
      continue;
    }
    if (p.hasVariants) {
      failed++;
      errors.push(`${p.name}: tracks stock on its variants — adjust the variant inventory instead`);
      continue;
    }
    const newStock = p.inventory + quantity;
    if (newStock < 0 || newStock > INT4_MAX) {
      failed++;
      errors.push(`Product ${productId}: INSUFFICIENT_STOCK`);
      continue;
    }
    plans.push({
      productId,
      name: p.name,
      previousStock: p.inventory,
      newStock,
      quantity,
      type,
      reason: optStr(raw.reason, 'reason'),
      reference: optStr(raw.reference, 'reference'),
    });
  }
  for (const p of plans) {
    db.run('UPDATE products SET inventory = ? WHERE id = ? AND store_id = ?', [
      p.newStock,
      p.productId,
      storeId,
    ]);
    history(db, {
      storeId,
      productId: p.productId,
      type: p.type,
      quantity: p.quantity,
      previousStock: p.previousStock,
      newStock: p.newStock,
      reason: p.reason,
      reference: p.reference,
      createdBy: userId,
    });
  }
  // no shadow re-sync: the Postgres bulk path does not do one either (recorded in CF-STOCK-1)
  return {
    successful: plans.length,
    failed,
    errors,
    applied: plans.map(p => ({
      productId: p.productId,
      name: p.name,
      previousStock: p.previousStock,
      newStock: p.newStock,
    })),
  };
}

/** VariantService.bulkUpdateInventory: absolute stock per variant of one product; an unknown variant fails alone. */
function setVariantInventory(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const productId = str(a.productId, 'productId');
  if (!Array.isArray(a.updates) || a.updates.length > 500) return fail('BAD_ARGS', 'updates');
  if (!product(db, storeId, productId)) return fail('NOT_FOUND', 'Product not found', 404);
  const results: Array<{
    variantId: string;
    success: boolean;
    reason?: 'STOCK_CHANGED';
    current?: number;
  }> = [];
  // INV-AUDIT-3: every stock change is a movement. The ledger row is keyed on the product and carries the VARIANT's before/after
  // (inventory-model.md); the actor and reason come from the caller (opening stock passes type 'initial').
  const type = a.type === undefined ? 'adjustment' : hType(a.type);
  const reason = optStr(a.reason, 'reason') ?? 'Variant stock update';
  const createdBy = optStr(a.userId, 'userId', 128);
  for (const u of a.updates as Array<Record<string, unknown>>) {
    const variantId = str(u.variantId, 'variantId');
    const target = int(u.inventory, 'inventory', 0);
    // `expected` = the stock the caller saw: a COMPARE, not a delta. The typed number is written only if the stock is still the
    // seen one. If the stock already IS the typed number the same save arrived twice: success, nothing written, no second history
    // row. Anything else is a change in between (a sale): the row fails alone with STOCK_CHANGED and the LIVE stock, nothing written.
    const expected = u.expected === undefined ? null : int(u.expected, 'expected');
    const before = db.all(
      'SELECT inventory FROM product_variants WHERE id = ? AND product_id = ?',
      [variantId, productId]
    )[0];
    if (expected !== null && before && (before.inventory as number) !== expected) {
      if ((before.inventory as number) === target) {
        results.push({ variantId, success: true });
      } else {
        results.push({
          variantId,
          success: false,
          reason: 'STOCK_CHANGED',
          current: before.inventory as number,
        });
      }
      continue;
    }
    const inventory = target;
    const r = db.run(
      expected === null
        ? 'UPDATE product_variants SET inventory = ? WHERE id = ? AND product_id = ?'
        : 'UPDATE product_variants SET inventory = ? WHERE id = ? AND product_id = ? AND inventory = ?',
      expected === null
        ? [inventory, variantId, productId]
        : [inventory, variantId, productId, expected]
    );
    if (r.changes > 0 && before && (before.inventory as number) !== inventory)
      history(db, {
        storeId,
        productId,
        type,
        quantity: inventory - (before.inventory as number),
        previousStock: before.inventory as number,
        newStock: inventory,
        reason,
        reference: variantId,
        createdBy,
      });
    results.push({ variantId, success: r.changes === 1 });
  }
  return {
    updated: results.filter(r => r.success).length,
    failed: results.filter(r => !r.success).length,
    results,
  };
}

/**
 * Disable / re-enable one variant (variant.service updateVariant on a DO store). A disabled variant is not stock
 * (inventory-model.md, Ruling M5-6), so a toggle on a variant that HOLDS units records them in the stock history in the SAME
 * transaction (issue 2146): quantity 0, previous = new = the variant's units, so no reader that sums movements is affected.
 * A call that changes nothing writes nothing.
 */
function setVariantActive(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const productId = str(a.productId, 'productId');
  const variantId = str(a.variantId, 'variantId');
  if (typeof a.isActive !== 'boolean') return fail('BAD_ARGS', 'isActive');
  if (!product(db, storeId, productId)) return fail('NOT_FOUND', 'Product not found', 404);
  const v = db.all(
    'SELECT inventory, is_active FROM product_variants WHERE id = ? AND product_id = ?',
    [variantId, productId]
  )[0] as { inventory: number; is_active: number } | undefined;
  if (!v) return fail('NOT_FOUND', 'Variant not found', 404);
  if (Boolean(v.is_active) === a.isActive) return { changed: false, historyId: null };
  db.run('UPDATE product_variants SET is_active = ? WHERE id = ? AND product_id = ?', [
    a.isActive ? 1 : 0,
    variantId,
    productId,
  ]);
  const historyId =
    v.inventory !== 0
      ? history(db, {
          storeId,
          productId,
          type: 'adjustment',
          quantity: 0,
          previousStock: v.inventory,
          newStock: v.inventory,
          reason: a.isActive
            ? `Variant re-enabled — ${v.inventory} unit(s) count as stock again`
            : `Variant disabled — ${v.inventory} unit(s) no longer count as stock`,
          reference: `variant:${variantId}`,
          createdBy: optStr(a.userId, 'userId'),
        })
      : null;
  return { changed: true, historyId };
}

function warehouseTarget(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const warehouseId = str(a.warehouseId, 'warehouseId');
  const productId = str(a.productId, 'productId');
  const variantId =
    a.variantId === undefined || a.variantId === null ? null : str(a.variantId, 'variantId');
  const wh = db.all('SELECT id, code FROM warehouses WHERE id = ? AND store_id = ?', [
    warehouseId,
    storeId,
  ])[0];
  if (!wh) return fail('WAREHOUSE_NOT_FOUND', 'Warehouse not found', 404);
  if (!product(db, storeId, productId)) return fail('PRODUCT_NOT_FOUND', 'Product not found', 404);
  if (!variantId && variantCount(db, productId) > 0)
    return fail(
      'VARIANT_PRODUCT',
      'This product tracks stock on its variants. Set the warehouse stock per variant instead.'
    );
  if (
    variantId &&
    db.all('SELECT 1 AS x FROM product_variants WHERE id = ? AND product_id = ?', [
      variantId,
      productId,
    ]).length === 0
  )
    return fail('VARIANT_NOT_FOUND', 'Variant not found', 404);
  return { warehouseId, productId, variantId, code: wh.code as string };
}

/**
 * #632: a sale decrements only the aggregate (`products` / `product_variants`), never a warehouse row, so the warehouse
 * shadow runs AHEAD of the real stock between reconciles. `syncAggregate` overwrites the aggregate with the shadow's SUM,
 * so a warehouse edit on a stale shadow resurrected every unit sold since (aggregate 6, shadow 10, +5 -> 15, not 11).
 * Bring the shadow back to the aggregate FIRST, in the same section, so the edit lands on the real numbers. A SKU with no
 * warehouse row yet keeps the old meaning (its first warehouse row defines the stock).
 */
function shadowInSync(
  db: SyncSql,
  storeId: string,
  t: { productId: string; variantId: string | null }
): void {
  const has = db.all(
    t.variantId
      ? 'SELECT 1 AS x FROM warehouse_stock WHERE store_id = ? AND product_id = ? AND variant_id = ? LIMIT 1'
      : 'SELECT 1 AS x FROM warehouse_stock WHERE store_id = ? AND product_id = ? AND variant_id IS NULL LIMIT 1',
    t.variantId ? [storeId, t.productId, t.variantId] : [storeId, t.productId]
  ).length;
  if (has) reconcileToAggregate(db, storeId, t.productId, t.variantId);
}

/** WarehouseService.setStock */
function setWarehouseStock(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const quantity = int(a.quantity, 'quantity');
  if (quantity < 0) return fail('INVALID_QUANTITY', 'Quantity cannot be negative');
  const t = warehouseTarget(db, storeId, a);
  shadowInSync(db, storeId, t);
  const before = db.all(
    t.variantId
      ? 'SELECT quantity FROM warehouse_stock WHERE store_id = ? AND warehouse_id = ? AND product_id = ? AND variant_id = ?'
      : 'SELECT quantity FROM warehouse_stock WHERE store_id = ? AND warehouse_id = ? AND product_id = ? AND variant_id IS NULL',
    t.variantId
      ? [storeId, t.warehouseId, t.productId, t.variantId]
      : [storeId, t.warehouseId, t.productId]
  )[0];
  const previousQty = (before?.quantity as number | undefined) ?? 0;
  const q = upsertWarehouseStock(db, { storeId, ...t, mode: 'set', value: quantity });
  syncAggregate(db, storeId, t.productId, t.variantId);
  // INV-AUDIT-3: same row shape as adjustWarehouseStock (warehouse-row before/after, reference = warehouse id)
  if (q !== previousQty) {
    const reason = optStr(a.reason, 'reason');
    history(db, {
      storeId,
      productId: t.productId,
      type: 'adjustment',
      quantity: q - previousQty,
      previousStock: previousQty,
      newStock: q,
      reason: reason ? `[Warehouse: ${t.code}] ${reason}` : `[Warehouse: ${t.code}] stock set`,
      reference: t.warehouseId,
      createdBy: optStr(a.userId, 'userId', 128),
    });
  }
  return { quantity: q };
}

/** WarehouseService.adjustStock: signed delta, floored at 0, with an audit row. */
function adjustWarehouseStock(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const delta = int(a.delta, 'delta');
  const t = warehouseTarget(db, storeId, a);
  shadowInSync(db, storeId, t);
  const before = db.all(
    t.variantId
      ? 'SELECT quantity FROM warehouse_stock WHERE store_id = ? AND warehouse_id = ? AND product_id = ? AND variant_id = ?'
      : 'SELECT quantity FROM warehouse_stock WHERE store_id = ? AND warehouse_id = ? AND product_id = ? AND variant_id IS NULL',
    t.variantId
      ? [storeId, t.warehouseId, t.productId, t.variantId]
      : [storeId, t.warehouseId, t.productId]
  )[0];
  const previousQty = (before?.quantity as number | undefined) ?? 0;
  const newQty = upsertWarehouseStock(db, { storeId, ...t, mode: 'add', value: delta });
  syncAggregate(db, storeId, t.productId, t.variantId);
  const reason = optStr(a.reason, 'reason');
  history(db, {
    storeId,
    productId: t.productId,
    type: delta >= 0 ? 'manual_add' : 'manual_remove',
    quantity: delta,
    previousStock: previousQty,
    newStock: newQty,
    reason: reason ? `[Warehouse: ${t.code}] ${reason}` : `[Warehouse: ${t.code}] delta adjustment`,
    reference: t.warehouseId,
    createdBy: optStr(a.userId, 'userId', 128),
  });
  return { newQuantity: newQty };
}

/**
 * `WarehouseService.reconcileWarehouseStockToAggregate` for one SKU (the order-refunded fanout): shadow back to the
 * aggregate, in one section. A store with no warehouse is a no-op, like Postgres.
 */
function reconcileWarehouseSku(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const productId = str(a.productId, 'productId');
  const variantId =
    a.variantId === undefined || a.variantId === null ? null : str(a.variantId, 'variantId');
  return { reconciled: reconcileToAggregate(db, storeId, productId, variantId), diff: 0 };
}

/**
 * `WarehouseService.backfillReconcileAll` (the daily and on-demand sweeps): every SKU that has a warehouse row, reconciled
 * to its aggregate. With exactly ONE active warehouse also every stocked product or active size that has no row yet (row
 * 437); with two or more it is not known where those units are, so none is added. One section per CALL, bounded by `limit`
 * (default 500) so a huge store is finished by the next tick rather than holding the DO; `more` says whether SKUs remain
 * after the cursor. A SKU that fails is counted, not fatal.
 */
function reconcileWarehouseAll(db: SyncSql, storeId: string, a: Record<string, unknown>) {
  const limit = a.limit === undefined ? 500 : int(a.limit, 'limit');
  const after = typeof a.afterKey === 'string' ? a.afterKey : '';
  const rowless =
    activeWarehouses(db, storeId).length === 1
      ? `UNION
         SELECT id, NULL FROM products p WHERE store_id = ?1 AND deleted_at IS NULL AND inventory > 0
            AND NOT EXISTS (SELECT 1 FROM product_variants x WHERE x.product_id = p.id)
         UNION
         SELECT v.product_id, v.id FROM product_variants v JOIN products p ON p.id = v.product_id
          WHERE p.store_id = ?1 AND p.deleted_at IS NULL AND v.is_active = 1 AND v.inventory > 0`
      : '';
  const skus = db.all(
    `SELECT p, v, p || '|' || COALESCE(v, '') AS k FROM (
       SELECT product_id AS p, variant_id AS v FROM warehouse_stock WHERE store_id = ?1 ${rowless}
     ) WHERE p || '|' || COALESCE(v, '') > ?2
      GROUP BY p, v ORDER BY k ASC LIMIT ?3`,
    [storeId, after, limit + 1]
  );
  const page = skus.slice(0, limit);
  let skusReconciled = 0;
  let skusFailed = 0;
  for (const r of page) {
    try {
      if (reconcileToAggregate(db, storeId, r.p as string, (r.v as string | null) ?? null))
        skusReconciled++;
    } catch {
      skusFailed++;
    }
  }
  return {
    skusReconciled,
    skusFailed,
    more: skus.length > limit,
    nextKey: page.length ? (page[page.length - 1].k as string) : null,
  };
}

const OPS: Record<
  Exclude<StockOpName, BooksOpName>,
  (db: SyncSql, storeId: string, a: Record<string, unknown>) => unknown
> = {
  adjustProduct,
  setProduct,
  bulkAdjustProducts,
  setVariantInventory,
  setVariantActive,
  setWarehouseStock,
  adjustWarehouseStock,
  reconcileWarehouseSku,
  reconcileWarehouseAll,
};

/**
 * Run one stock operation for `storeId`. THROWS `MoneyError` for a refusal (the DO wrapper turns it into an answer);
 * everything it wrote is rolled back with it. `now` is injectable for the key-expiry test.
 */
export function runStockOp(
  db: SyncSql,
  storeId: string,
  op: string,
  args: unknown,
  key?: string,
  now: () => number = Date.now
): unknown {
  const table = { ...OPS, ...BOOKS_OPS } as Record<
    string,
    (db: SyncSql, storeId: string, a: Record<string, unknown>) => unknown
  >;
  if (!Object.prototype.hasOwnProperty.call(table, op))
    throw new MoneyError('STOCK_OP_NOT_ALLOWED', `stock operation ${op}`, 400);
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw new MoneyError('BAD_ARGS', 'args', 400);
  if (key !== undefined && !KEY_RE.test(key))
    throw new MoneyError('BAD_IDEMPOTENCY_KEY', 'key', 400);
  const fp = fingerprint(`${op}:${canonicalJson(args)}`);
  return db.transactionSync(() => {
    if (key) {
      const prior = db.all('SELECT op, fp, result, at FROM _stock_ops WHERE k = ?', [key])[0];
      if (prior && (prior.at as number) > now() - KEY_TTL_MS) {
        if (prior.fp !== fp)
          throw new MoneyError('IDEMPOTENCY_KEY_REUSED', 'key used for another operation', 409);
        return JSON.parse(prior.result as string);
      }
      if (prior) db.run('DELETE FROM _stock_ops WHERE k = ?', [key]);
    }
    const out = table[op](db, storeId, args as Record<string, unknown>);
    if (key) {
      db.run('DELETE FROM _stock_ops WHERE at < ?', [now() - KEY_TTL_MS]);
      db.run('INSERT INTO _stock_ops (k, op, fp, result, at) VALUES (?, ?, ?, ?, ?)', [
        key,
        op,
        fp,
        JSON.stringify(out),
        now(),
      ]);
    }
    return out;
  });
}
