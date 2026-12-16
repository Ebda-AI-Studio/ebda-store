/**
 * Register row 3252, the REQUEST half: `GET /stores/:storeId/orders/:id` gives the shopper's private status link (`statusUrl`) to
 * the store's own staff and NEVER to a customer reading the order. Only the token decode (`authenticate`), the store access check,
 * the order read and the store row are faked; requireCustomerStoreMatch and the route itself are the real ones, and the status
 * link is signed for real (a link that opens exactly this order).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const STORE = '11111111-1111-4111-8111-111111111111';
const ORDER = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  getById: vi.fn(),
  storeFind: vi.fn(),
}));

vi.mock('@api/middleware/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/auth')>()),
  authenticate: (
    req: { headers: Record<string, string | undefined>; user?: unknown },
    res: { status: (n: number) => { json: (b: unknown) => void } },
    next: () => void
  ) => {
    const raw = req.headers['x-user'];
    if (!raw) return res.status(401).json({ success: false, error: { code: 'TOKEN_INVALID' } });
    req.user = JSON.parse(raw);
    next();
  },
}));
vi.mock('@api/middleware/store-access', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/store-access')>()),
  checkStoreAccess: async () => ({ ok: true }),
}));
vi.mock('@api/services/order.service', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/services/order.service')>()),
  OrderService: { getById: h.getById, getByOrderNumber: h.getById },
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/repo-factory')>()),
  storeDb: async () => ({ store: { findUnique: h.storeFind } }),
}));

async function get(user: object) {
  const { default: router } = await import('@api/routes/order.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  const a = express();
  a.use(express.json());
  a.use('/api/v1/stores/:storeId/orders', router);
  a.use(errorHandler);
  return request(a)
    .get(`/api/v1/stores/${STORE}/orders/${ORDER}`)
    .set({ 'x-user': JSON.stringify(user), authorization: 'Bearer t' });
}

beforeEach(() => {
  process.env.ORDER_STATUS_LINK_SECRET = 'x'.repeat(40);
  h.getById.mockReset().mockResolvedValue({
    id: ORDER,
    storeId: STORE,
    status: 'confirmed',
    customerId: 'cust-1',
    items: [],
  });
  h.storeFind.mockReset().mockResolvedValue({ slug: 'souq', domain: null });
});

describe('statusUrl on the order read', () => {
  it('the store owner gets a signed link on the shop address that opens exactly this order', async () => {
    const res = await get({ userId: 'owner-1', role: 'store_admin', storeId: STORE });
    expect(res.status).toBe(200);
    const url = res.body.data.order.statusUrl as string;
    expect(url).toMatch(/^https:\/\/souq\.[^/]+\/o\/[^/]+$/);
    const { verifyOrderStatusLinkToken } = await import('@api/lib/order-status-link-token');
    expect(verifyOrderStatusLinkToken(url.split('/o/')[1])).toEqual({
      storeId: STORE,
      orderId: ORDER,
    });
  });

  it('the shopper reading their own order gets no statusUrl', async () => {
    const res = await get({ userId: 'cust-1', role: 'customer', storeId: STORE });
    expect(res.status).toBe(200);
    expect('statusUrl' in res.body.data.order).toBe(false);
  });

  it('a cancelled order has no link even for the store owner', async () => {
    h.getById.mockResolvedValue({ id: ORDER, storeId: STORE, status: 'cancelled', items: [] });
    const res = await get({ userId: 'owner-1', role: 'store_admin', storeId: STORE });
    expect('statusUrl' in res.body.data.order).toBe(false);
  });
});
