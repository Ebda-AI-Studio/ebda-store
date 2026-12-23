/**
 * Row 1058: a new place in a collection writes no column of the product row, so the reorder route moves `updatedAt` itself.
 * Without it the undo of a Shopify import takes the draft for untouched. Only the products whose place really changes are marked.
 */
import { describe, it, expect, vi } from 'vitest';

const w = vi.hoisted(() => ({ touch: vi.fn() }));
const [A, B, C] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);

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

  writeLimiter: (_r: unknown, _s: unknown, next: () => void) => next(),
  auditLog: vi.fn(),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWriter: async () => ({
    category: { findFirst: async () => ({ id: 'cat' }) },
    product: { updateMany: w.touch },
    productCategory: {
      findMany: async () => [A, B, C].map((productId, position) => ({ productId, position })),
      updateMany: vi.fn(),
    },
    $transaction: async (ops: unknown[]) => Promise.all(ops),
  }),
  storeDb: vi.fn(),
  storeUpdate: vi.fn(),
}));
vi.mock('../../apps/api/src/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  invalidateStoreCategoriesCaches: vi.fn(),
}));

import categoryRoutes from '../../apps/api/src/routes/category.routes';

type Handler = (req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>;
const reorder = (
  categoryRoutes as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: Handler }> } }>;
  }
).stack.find(l => l.route?.path === '/:categoryId/products/reorder')!.route!;

describe('PUT /categories/:categoryId/products/reorder', () => {
  it('marks the products that moved as edited, and only those', async () => {
    const next = vi.fn();
    const req = {
      params: { storeId: 's1', categoryId: 'cat' },
      body: { orderedProductIds: [A, C, B] },
    };
    const res = { json: vi.fn(), status: vi.fn() };
    await reorder.stack[reorder.stack.length - 1].handle(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(w.touch).toHaveBeenCalledTimes(1);
    expect(w.touch).toHaveBeenCalledWith({
      where: { id: { in: [C, B] }, storeId: 's1' },
      data: { updatedAt: expect.any(Date) },
    });
  });
});
