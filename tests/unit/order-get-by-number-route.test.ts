/**
 * Register 11-24 QA: opening an order by its NUMBER (the printed one) answered "Order not found". GET /orders/:id
 * resolves a UUID by id and anything else by order number, scoped to the store. Mutation: send every value to
 * getById, the number case goes red.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({ getById: vi.fn(), getByOrderNumber: vi.fn() }));

vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'u1', role: 'store_admin' };
    next();
  },
  authorize: () => (_req: any, _res: any, next: any) => next(),
  rejectImpersonated: (_req: any, _res: any, next: any) => next(),
  customerUserId: () => undefined,
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: any, _res: any, next: any) => next(),
  checkStoreAccess: async () => ({ ok: true }),
}));
vi.mock('@api/middleware/customer-store-match', () => ({
  requireCustomerStoreMatch: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  exportLimiter: (_q: any, _s: any, n: any) => n(),
  adminReadLimiter: (_q: any, _s: any, n: any) => n(),
  auditLog: vi.fn().mockResolvedValue(undefined),
  writeLimiter: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/rbac', () => ({
  hasPermission: () => true,
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn() }));
vi.mock('@api/services/order.service', () => ({
  OrderService: {
    getById: (...a: unknown[]) => h.getById(...a),
    getByOrderNumber: (...a: unknown[]) => h.getByOrderNumber(...a),
  },
  assertValidTransition: vi.fn(),
}));
vi.mock('@api/services/invoice.service', () => ({ InvoiceService: {} }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({ PaymentService: {} }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/public-cache', () => ({
  invalidateCached: vi.fn(),
  invalidateCachedPrefix: vi.fn(),
  invalidateStoreProductCaches: vi.fn(),
  invalidateCustomersCache: vi.fn(),
}));
vi.mock('exceljs', () => ({ default: class {} }));

const STORE = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';

async function app() {
  const { default: orders } = await import('@api/routes/order.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  const server = express();
  server.use('/api/v1/stores/:storeId/orders', orders);
  server.use(errorHandler);
  return server;
}

beforeEach(() => {
  vi.clearAllMocks();
  const order = { id: ORDER_ID, orderNumber: 'EB-1234', customerId: null, items: [], payments: [] };
  h.getById.mockResolvedValue(order);
  h.getByOrderNumber.mockResolvedValue(order);
});

describe('GET /orders/:id accepts the order number', () => {
  it('a UUID resolves by id', async () => {
    const res = await request(await app()).get(`/api/v1/stores/${STORE}/orders/${ORDER_ID}`);
    expect(res.status).toBe(200);
    expect(h.getById).toHaveBeenCalledWith(STORE, ORDER_ID, {
      withReceiptState: true,
      withWarehouseAllocations: true,
    });
    expect(h.getByOrderNumber).not.toHaveBeenCalled();
  });
  it('an order number resolves by number, scoped to the store', async () => {
    const res = await request(await app()).get(`/api/v1/stores/${STORE}/orders/EB-1234`);
    expect(res.status).toBe(200);
    expect(h.getByOrderNumber).toHaveBeenCalledWith(STORE, 'EB-1234', { withReceiptState: true });
    expect(h.getById).not.toHaveBeenCalled();
  });
});
