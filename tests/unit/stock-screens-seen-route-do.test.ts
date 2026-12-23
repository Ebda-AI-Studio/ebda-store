/**
 * Three stock screens, on the production path: the HTTP routes, the real services and the REAL Durable Object stock
 * operations (real wire codec, `answerStockOp`, `runStockOp`, DO schema on SQLite).
 *  - bulk edit "set stock" for products without sizes (`inventory.seen`)
 *  - a new stock adjustment (`seenQty` on a line)
 *  - a count line of the scan screen (`seenQty`)
 * A sale after the merchant saw the number answers 409 STOCK_CHANGED with the live number and the sale stays; a call without
 * the seen number keeps today's behaviour. Each case goes red when the seen number is dropped from the route schema, the
 * service call or the op.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { AppError } from '../../apps/api/src/middleware/error-handler';
import { answerStockOp, decodeRpc, encodeRpc, ensureStockOpsSchema } from '@ebda-src/repo';

const raw = openSqlite();
const sync = nodeSyncSql(raw);
ensureStockOpsSchema(sync);
const lite = createPrismaLite(META, nodeSqlRunner(raw), 'store-do', { unscoped: true }) as any;

// every stock op goes to the real DO op, a refusal keeps its code, status and details like the Worker client does
const stock: Record<string, (a: Record<string, unknown>) => Promise<unknown>> = new Proxy(
  {},
  {
    get: (_t, op: string) =>
      op === 'then'
        ? undefined // the proxy is awaited: it must not look like a promise
        : async (a: Record<string, unknown>) => {
            const r = answerStockOp(sync, 'shop-a', op, encodeRpc(a));
            // the same refusal the Worker's stock client raises (repo-factory `call`)
            if (!r.ok) throw new AppError(r.status, r.code, r.message, r.meta);
            return decodeRpc(r.json);
          },
  }
);

vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWriter: async () => lite,
  storeDb: async () => lite,
  storeMoney: async () => ({}),
  storeStock: async () => stock,
  storeRepo: async () => ({ storeId: 'shop-a', backend: 'do', db: lite, writer: lite, stock }),
}));
vi.mock('../../apps/api/src/lib/public-cache', () => ({
  invalidateCached: vi.fn(),
  invalidateCachedPrefix: vi.fn(),
  invalidateStoreProductCaches: vi.fn(),
  invalidateStoreCategoriesCaches: vi.fn(),
  getCached: vi.fn(),
  setEdgeCache: vi.fn(),
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../apps/api/src/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('../../apps/api/src/lib/jobs/store-db', () => ({
  runInStoreCtx: (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('../../apps/api/src/services/r2-cleanup.service', () => ({
  deleteR2ObjectIfOrphan: vi.fn(),
  cleanupRemovedImages: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/slug-redirect.service', () => ({
  recordSlugRedirect: vi.fn(),
}));
vi.mock('@ebda/database', () => ({
  prisma: { store: { findUnique: async () => ({ id: 'shop-a', name: 'Shop', slug: 'shop' }) } },
  Prisma: { sql: () => ({}), raw: () => ({}), join: () => ({}), empty: {} },
  ProductStatus: {},
  OrderStatus: {},
  InventoryChangeType: {},
  SlugEntityType: { PRODUCT: 'PRODUCT' },
  ambientScope: () => ({ userId: 'u1' }),
  withMoneyTx: vi.fn(),
  currentTenantGucs: () => ({ storeId: 'shop-a' }),
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('../../apps/api/src/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-1', role: 'store_admin' };
    next();
  },
  authorize: () => (_q: any, _s: any, next: any) => next(),
}));
vi.mock('../../apps/api/src/middleware/rbac', () => ({
  requirePermission: () => (_q: any, _s: any, next: any) => next(),
}));
vi.mock('../../apps/api/src/middleware/store-access', () => ({
  requireStoreAccess: (_q: any, _s: any, next: any) => next(),
  checkStoreAccess: (_q: any, _s: any, next: any) => next(),
}));
vi.mock('../../apps/api/src/middleware/feature-gate', () => ({
  requireFeature: () => (_q: any, _s: any, next: any) => next(),
}));
vi.mock('../../apps/api/src/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  adminSearchLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
  adminReadLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
  auditLog: vi.fn(),
  writeLimiter: (_q: any, _s: any, next: any) => next(),
  publicTenantLimiter: (_q: any, _s: any, next: any) => next(),
}));
vi.mock('../../apps/api/src/middleware/tenant-context', () => ({
  tenantContext: (_q: any, _s: any, next: any) => next(),
}));

import productRoutes from '../../apps/api/src/routes/product.routes';
import adjustmentRoutes from '../../apps/api/src/routes/stock-adjustments.routes';
import inventoryRoutes from '../../apps/api/src/routes/inventory.routes';
import { errorHandler } from '../../apps/api/src/middleware/error-handler';

const app = express();
app.use(express.json());
app.use('/api/v1/stores/:storeId/products', productRoutes);
app.use('/api/v1/stores', adjustmentRoutes);
app.use('/api/v1/stores', inventoryRoutes);
app.use(errorHandler);

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '11111111-1111-4111-8111-111111111112';
const V = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const inv = (id: string) =>
  (raw.prepare('SELECT inventory FROM products WHERE id = ?').get(id) as any).inventory as number;
const varInv = () =>
  (raw.prepare('SELECT inventory FROM product_variants WHERE id = ?').get(V) as any)
    .inventory as number;
const count = (table: string) =>
  (raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as any).n as number;

beforeEach(() => {
  raw.exec(
    'DELETE FROM count_lines; DELETE FROM count_sessions; DELETE FROM stock_adjustment_items; DELETE FROM stock_adjustments; DELETE FROM inventory_history; DELETE FROM product_variants; DELETE FROM products;'
  );
  raw.exec(`
    INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('${P1}', 'shop-a', 'Tee', 'tee', 10000, 10, 'draft');
    INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('${P2}', 'shop-a', 'Cap', 'cap', 5000, 20, 'draft');
  `);
});

describe('bulk edit, set stock of products without sizes', () => {
  const bulk = (inventory: Record<string, unknown>) =>
    request(app)
      .post('/api/v1/stores/shop-a/products/bulk-update')
      .send({ productIds: [P1, P2], fields: { inventory } });

  it('a sale after the list was loaded: that product keeps the sale and is named with the live number, the other is written', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P1}'`); // sold 2 of the 10 the merchant saw
    const res = await bulk({ mode: 'set', value: 50, seen: { [P1]: 10, [P2]: 20 } });
    expect(res.status).toBe(200);
    expect(res.body.data.updated).toBe(1);
    expect(res.body.data.stockChanged).toEqual([{ productId: P1, name: 'Tee', current: 8 }]);
    expect(inv(P1)).toBe(8);
    expect(inv(P2)).toBe(50);
  });

  it('every product still as seen: all are written', async () => {
    const res = await bulk({ mode: 'set', value: 50, seen: { [P1]: 10, [P2]: 20 } });
    expect(res.status).toBe(200);
    expect(res.body.data.stockChanged).toBeUndefined();
    expect([inv(P1), inv(P2)]).toEqual([50, 50]);
  });

  it('the same save twice writes nothing more', async () => {
    const body = { mode: 'set', value: 50, seen: { [P1]: 10, [P2]: 20 } };
    await bulk(body);
    const rows = count('inventory_history');
    const again = await bulk(body);
    expect(again.status).toBe(200);
    expect(count('inventory_history')).toBe(rows);
    expect([inv(P1), inv(P2)]).toEqual([50, 50]);
  });

  it('typed = seen, but a sale made the live stock lower: named with the live number, nothing written, not counted as saved', async () => {
    raw.exec(`UPDATE products SET inventory = 3 WHERE id = '${P1}'`); // the list showed 10; typed 10
    const rows = count('inventory_history');
    const res = await request(app)
      .post('/api/v1/stores/shop-a/products/bulk-update')
      .send({
        productIds: [P1],
        fields: { inventory: { mode: 'set', value: 10, seen: { [P1]: 10 } } },
      });
    expect(res.status).toBe(200);
    expect(res.body.data.stockChanged).toEqual([{ productId: P1, name: 'Tee', current: 3 }]);
    expect(res.body.data.updated).toBe(0);
    expect(inv(P1)).toBe(3);
    expect(count('inventory_history')).toBe(rows);
  });

  it('typed = seen = live: success, nothing written, no history row', async () => {
    const rows = count('inventory_history');
    const res = await request(app)
      .post('/api/v1/stores/shop-a/products/bulk-update')
      .send({
        productIds: [P1],
        fields: { inventory: { mode: 'set', value: 10, seen: { [P1]: 10 } } },
      });
    expect(res.status).toBe(200);
    expect(res.body.data.stockChanged).toBeUndefined();
    expect(inv(P1)).toBe(10);
    expect(count('inventory_history')).toBe(rows);
  });

  it('without the seen numbers it is written as before (callers that do not send them)', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P1}'`);
    const res = await bulk({ mode: 'set', value: 50 });
    expect(res.status).toBe(200);
    expect(inv(P1)).toBe(50);
  });
});

describe('a new stock adjustment line', () => {
  const create = (items: Array<Record<string, unknown>>) =>
    request(app)
      .post('/api/v1/stores/shop-a/stock-adjustments')
      .send({ type: 'cycle_count', items });

  it('a sale after the page was loaded: 409 with the live number, nothing drafted, the sale stays', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P1}'`);
    const res = await create([{ productId: P1, newQty: 12, seenQty: 10 }]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STOCK_CHANGED');
    expect(res.body.error.details).toEqual({
      items: [{ productId: P1, variantId: null, current: 8 }],
    });
    expect(count('stock_adjustments')).toBe(0);
    expect(inv(P1)).toBe(8);
  });

  it('stock still as seen: the draft is made with the typed change', async () => {
    const res = await create([{ productId: P1, newQty: 12, seenQty: 10 }]);
    expect(res.status).toBe(201);
    const item = raw
      .prepare('SELECT previous_qty, delta_qty FROM stock_adjustment_items')
      .get() as any;
    expect(item).toMatchObject({ previous_qty: 10, delta_qty: 2 });
  });

  it('without seenQty the draft is made as before', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P1}'`);
    const res = await create([{ productId: P1, newQty: 12 }]);
    expect(res.status).toBe(201);
  });
});

describe('a count line of the scan screen', () => {
  const line = (body: Record<string, unknown>) =>
    request(app).post(`/api/v1/stores/shop-a/inventory/count-sessions/${SESSION}/lines`).send(body);
  beforeEach(() => {
    raw.exec(
      `INSERT INTO count_sessions (id, store_id, status, created_by, created_at, updated_at) VALUES ('${SESSION}', 'shop-a', 'open', 'admin-1', 1, 1)`
    );
  });

  it('units sold after the scan are not in the count: 409 with the live number, no line, the sale stays', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P1}'`);
    const res = await line({ productId: P1, countedQty: 10, seenQty: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STOCK_CHANGED');
    expect(res.body.error.details).toEqual({ current: 8 });
    expect(count('count_lines')).toBe(0);
    expect(inv(P1)).toBe(8);
  });

  it('stock still as seen: the line is taken with the variance against it', async () => {
    const res = await line({ productId: P1, countedQty: 7, seenQty: 10 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ systemQty: 10, variance: -3 });
  });

  it('the same line twice keeps one line', async () => {
    await line({ productId: P1, countedQty: 7, seenQty: 10 });
    expect((await line({ productId: P1, countedQty: 7, seenQty: 10 })).status).toBe(201);
    expect(count('count_lines')).toBe(1);
  });

  it('without seenQty the line is taken as before', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P1}'`);
    const res = await line({ productId: P1, countedQty: 10 });
    expect(res.status).toBe(201);
    expect(res.body.data.variance).toBe(2);
  });
});

// keep the unused fixtures honest: a variant row exists for the other tests of this world
void V;
void varInv;
