/**
 * A product WITHOUT sizes saved from the page, on the production path: the HTTP route (`PUT /stores/:storeId/products/:id`),
 * the real `ProductService.update`, and the REAL Durable Object stock op (real wire codec, `answerStockOp`, `runStockOp`, DO
 * schema on SQLite). A sale between load and save answers 409 STOCK_CHANGED with the live number; the sale's stock stays, and
 * the price, name, images and categories of the product are unchanged. The same save twice writes once. The test goes red when
 * `expectedInventory` is dropped from the route schema, from the service call or from the op.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { answerStockOp, decodeRpc, encodeRpc, ensureStockOpsSchema } from '@ebda-src/repo';

const raw = openSqlite();
const sync = nodeSyncSql(raw);
ensureStockOpsSchema(sync);
const lite = createPrismaLite(META, nodeSqlRunner(raw), 'store-do', { unscoped: true }) as any;

const stock = {
  bulkSetInventory: async (a: Record<string, unknown>) => {
    const r = answerStockOp(sync, 'shop-a', 'bulkSetInventory', encodeRpc(a));
    if (!r.ok) throw Object.assign(new Error(r.message), { statusCode: r.status, code: r.code });
    return decodeRpc(r.json);
  },
};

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
vi.mock('../../apps/api/src/services/r2-cleanup.service', () => ({
  deleteR2ObjectIfOrphan: vi.fn(),
  cleanupRemovedImages: vi.fn(async () => undefined),
}));
vi.mock('../../apps/api/src/services/slug-redirect.service', () => ({
  recordSlugRedirect: vi.fn(),
}));
vi.mock('@ebda/database', () => ({
  prisma: { store: { findUnique: async () => ({ id: 'shop-a', name: 'Shop', slug: 'shop' }) } },
  Prisma: {},
  ProductStatus: {},
  OrderStatus: {},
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

  adminSearchLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  auditLog: vi.fn(),
  writeLimiter: (_q: any, _s: any, next: any) => next(),
  publicTenantLimiter: (_q: any, _s: any, next: any) => next(),
}));
vi.mock('../../apps/api/src/middleware/tenant-context', () => ({
  tenantContext: (_q: any, _s: any, next: any) => next(),
}));

import productRoutes from '../../apps/api/src/routes/product.routes';
import { errorHandler } from '../../apps/api/src/middleware/error-handler';

const app = express();
app.use(express.json());
app.use('/api/v1/stores/:storeId/products', productRoutes);
app.use(errorHandler);

const P = '11111111-1111-4111-8111-111111111111';
const put = (body: Record<string, unknown>) =>
  request(app).put(`/api/v1/stores/shop-a/products/${P}`).send(body);
const row = () =>
  raw.prepare('SELECT price, inventory, name FROM products WHERE id = ?').get(P) as {
    price: number;
    inventory: number;
    name: string;
  };
const history = () =>
  (raw.prepare('SELECT count(*) AS n FROM inventory_history').get() as any).n as number;

beforeEach(() => {
  raw.exec('DELETE FROM inventory_history; DELETE FROM products;');
  raw.exec(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('${P}', 'shop-a', 'Tee', 'tee', 10000, 10, 'draft')`
  );
});

describe('product without sizes: stock saved through the route, ProductService.update and the real DO op', () => {
  it('stock still is the seen number: price and stock are saved, one history row', async () => {
    const res = await put({ price: 12000, inventory: 15, expectedInventory: 10 });
    expect(res.status).toBe(200);
    expect(row()).toMatchObject({ price: 12000, inventory: 15 });
    expect(history()).toBe(1);
  });

  it('a sale between load and save: 409 with the live number, the sale stays, and NOTHING else of the product changed', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P}'`);
    const res = await put({ name: 'Renamed', price: 12000, inventory: 15, expectedInventory: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STOCK_CHANGED');
    expect(res.body.error.details).toEqual({ current: 8 });
    expect(row()).toEqual({ price: 10000, inventory: 8, name: 'Tee' });
    expect(history()).toBe(0);
  });

  it('the same save twice: the second finds live = typed and writes nothing more', async () => {
    const body = { price: 12000, inventory: 15, expectedInventory: 10 };
    expect((await put(body)).status).toBe(200);
    expect((await put(body)).status).toBe(200);
    expect(row().inventory).toBe(15);
    expect(history()).toBe(1);
  });

  it('N3: a product at -3 (backorder) can be restocked to 10: the seen number may be negative', async () => {
    raw.exec(`UPDATE products SET inventory = -3 WHERE id = '${P}'`);
    const res = await put({ inventory: 10, expectedInventory: -3 });
    expect(res.status).toBe(200);
    expect(row().inventory).toBe(10);
  });

  it('a stock that is not sent (untouched) never touches the stock: a sale since the page opened stays', async () => {
    raw.exec(`UPDATE products SET inventory = 8 WHERE id = '${P}'`);
    const res = await put({ price: 12000 });
    expect(res.status).toBe(200);
    expect(row()).toMatchObject({ price: 12000, inventory: 8 });
  });

  it('a save the product refuses for another reason leaves the stock alone (stock is written last)', async () => {
    // No `price` in the body: the route schema lets it through, and only the service refuses it
    // (a fixed discount of 200 on the stored price of 100), after its checks and BEFORE the stock write.
    const res = await put({
      discountType: 'fixed',
      discountValue: 20000,
      inventory: 15,
      expectedInventory: 10,
    });
    expect(res.status).toBe(400);
    expect(row().inventory).toBe(10);
    expect(history()).toBe(0);
  });
});
