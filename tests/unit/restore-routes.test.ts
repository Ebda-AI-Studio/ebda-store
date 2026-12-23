/**
 * The admin's "Undo" after a delete: POST /products/:id/restore and POST /categories/:categoryId/restore.
 * Same route-stack technique as product-faq-tenant-scoping.test.ts: the real handlers, auth middleware stubbed.
 * Covered per endpoint: a store-B id used by a store-A caller is 404 and writes nothing; a live (not deleted) id is 404;
 * a second restore is 404; a success writes the audit row. The tenant scope is the `storeId` in the lookup: the first
 * test of each pair fails if it is removed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const w = vi.hoisted(() => ({
  catFindFirst: vi.fn(),
  catUpdate: vi.fn(),
  restore: vi.fn(),
  audit: vi.fn(),
  invalCats: vi.fn(),
  invalProducts: vi.fn(),
}));

vi.mock('@ebda/database', () => ({ prisma: {}, SlugEntityType: {} }));
vi.mock('../../apps/api/src/middleware/auth', () => ({
  authenticate: (_r: unknown, _s: unknown, next: () => void) => next(),
  authorize: () => (_r: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../apps/api/src/middleware/rbac', () => ({
  requirePermission: () => (_r: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../apps/api/src/middleware/store-access', () => ({
  requireStoreAccess: (_r: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../apps/api/src/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  adminReadLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  adminSearchLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  writeLimiter: (_r: unknown, _s: unknown, next: () => void) => next(),
  auditLog: w.audit,
}));
vi.mock('../../apps/api/src/middleware/feature-gate', () => ({
  requireFeature: () => (_r: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWriter: async () => ({ category: { findFirst: w.catFindFirst, update: w.catUpdate } }),
  storeDb: vi.fn(),
  storeUpdate: vi.fn(),
}));
vi.mock('../../apps/api/src/services/product.service', () => ({
  ProductService: { restore: w.restore },
}));
vi.mock('../../apps/api/src/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  invalidateStoreCategoriesCaches: w.invalCats,
  invalidateStoreProductCaches: w.invalProducts,
  invalidateStoreProductCache: w.invalProducts,
}));

import productRoutes from '../../apps/api/src/routes/product.routes';
import categoryRoutes from '../../apps/api/src/routes/category.routes';
import { AppError } from '../../apps/api/src/middleware/error-handler';

type Handler = (req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>;
function handlerOf(router: unknown, path: string): Handler {
  const layer = (
    router as {
      stack: Array<{
        route?: {
          path: string;
          methods: Record<string, boolean>;
          stack: Array<{ handle: Handler }>;
        };
      }>;
    }
  ).stack.find(l => l.route?.path === path && l.route.methods.post);
  if (!layer?.route) throw new Error(`POST ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function call(h: Handler, params: Record<string, string>) {
  const json = vi.fn();
  const res = { status: vi.fn(() => ({ json })), json };
  const next = vi.fn();
  const req = { params, user: { userId: 'u1' }, ip: '1.1.1.1', headers: {} };
  return h(req, res, next).then(() => ({ res, json, next }));
}

beforeEach(() => vi.clearAllMocks());

describe('POST /categories/:categoryId/restore', () => {
  const h = () => handlerOf(categoryRoutes, '/:categoryId/restore');

  it("store A's caller with store B's category id gets 404 and nothing is written", async () => {
    w.catFindFirst.mockResolvedValue(null); // the lookup is scoped to storeId, so B's row is invisible
    const { res, json } = await call(h(), { storeId: 'store-a', categoryId: 'cat-of-b' });
    expect(w.catFindFirst).toHaveBeenCalledWith({
      where: { id: 'cat-of-b', storeId: 'store-a', deletedAt: { not: null } },
    });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
    expect(w.catUpdate).not.toHaveBeenCalled();
  });

  it('a category that is not deleted is 404 (the lookup demands deletedAt not null)', async () => {
    w.catFindFirst.mockResolvedValue(null);
    const { res } = await call(h(), { storeId: 'store-a', categoryId: 'live' });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(w.catUpdate).not.toHaveBeenCalled();
  });

  it('restores a deleted category, audits it, and a second restore is 404', async () => {
    w.catFindFirst.mockResolvedValueOnce({ id: 'c1', name: 'Dates', sizeChartId: null });
    w.catUpdate.mockResolvedValue({});
    const first = await call(h(), { storeId: 'store-a', categoryId: 'c1' });
    expect(w.catUpdate).toHaveBeenCalledWith({
      where: { id: 'c1', storeId: 'store-a' },
      data: { deletedAt: null },
    });
    expect(w.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'category.restored', resourceId: 'c1' })
    );
    expect(first.json).toHaveBeenCalledWith({
      success: true,
      data: { message: 'Category restored' },
    });
    expect(w.invalCats).toHaveBeenCalledWith('store-a');

    w.catFindFirst.mockResolvedValueOnce(null); // now live: no longer deleted
    const second = await call(h(), { storeId: 'store-a', categoryId: 'c1' });
    expect(second.res.status).toHaveBeenCalledWith(404);
    expect(w.catUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('POST /products/:id/restore', () => {
  const h = () => handlerOf(productRoutes, '/:id/restore');

  it("passes the caller's storeId to the service (store B's id is 404, nothing audited)", async () => {
    w.restore.mockRejectedValue(new AppError(404, 'NOT_FOUND', 'Product not found or not deleted'));
    const { next } = await call(h(), { storeId: 'store-a', id: 'prod-of-b' });
    expect(w.restore).toHaveBeenCalledWith('store-a', 'prod-of-b');
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
    expect(w.audit).not.toHaveBeenCalled();
  });

  it('a SKU or barcode now used by a live product is a 409 passed through, nothing audited', async () => {
    w.restore.mockRejectedValue(new AppError(409, 'SKU_TAKEN', 'taken'));
    const { next } = await call(h(), { storeId: 'store-a', id: 'p1' });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 409, code: 'SKU_TAKEN' })
    );
    expect(w.audit).not.toHaveBeenCalled();
  });

  it('restores, audits with the product name, and a second restore is 404', async () => {
    w.restore.mockResolvedValueOnce({ name: 'Medjool' });
    const first = await call(h(), { storeId: 'store-a', id: 'p1' });
    expect(w.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'product.restored',
        resourceId: 'p1',
        details: { name: 'Medjool' },
      })
    );
    expect(first.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));

    w.restore.mockRejectedValueOnce(
      new AppError(404, 'NOT_FOUND', 'Product not found or not deleted')
    );
    const second = await call(h(), { storeId: 'store-a', id: 'p1' });
    expect(second.next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
    expect(w.audit).toHaveBeenCalledTimes(1);
  });
});
