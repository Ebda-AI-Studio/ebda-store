/**
 * The shopper's private status link for the owner's hand-sent WhatsApp message: staff with orders:read only, the order must
 * belong to the URL's store (foreign id = 404, never a signed link), the link verifies back to THAT store + order, and an
 * unset signing secret gives `url: null` instead of an error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const orderFind = vi.fn();
const storeFind = vi.fn();
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ order: { findUnique: orderFind }, store: { findUnique: storeFind } }),
}));
vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, res: any, next: any) => {
    const role = req.header('x-role');
    if (!role) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED' } });
    req.user = { userId: 'u1', role };
    next();
  },
  authorize:
    (...roles: string[]) =>
    (req: any, res: any, next: any) =>
      roles.includes(req.user.role)
        ? next()
        : res.status(403).json({ success: false, error: { code: 'FORBIDDEN' } }),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (req: any, res: any, next: any) =>
    req.header('x-deny-store')
      ? res.status(403).json({ success: false, error: { code: 'FORBIDDEN' } })
      : next(),
}));
vi.mock('@api/middleware/rbac', () => ({
  requirePermission: () => (req: any, res: any, next: any) =>
    req.header('x-no-perm')
      ? res.status(403).json({ success: false, error: { code: 'FORBIDDEN' } })
      : next(),
}));

const STORE = '3f2a91c4-7b1e-4d0a-9c55-0e8a1f2b3c4d';
const O1 = '11111111-1111-4111-8111-111111111111';
const url = `/stores/${STORE}/orders/${O1}/status-link`;
let app: express.Express;

beforeEach(async () => {
  vi.stubEnv('ORDER_STATUS_LINK_SECRET', 'x'.repeat(40));
  orderFind.mockReset().mockResolvedValue({ id: O1 });
  storeFind.mockReset().mockResolvedValue({ slug: 'nour', domain: null });
  if (!app) {
    const { default: router } = await import('@api/routes/order-status-link.routes');
    const { errorHandler } = await import('@api/middleware/error-handler');
    app = express();
    app.use('/stores/:storeId/orders', router);
    app.use(errorHandler);
  }
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /:orderId/status-link', () => {
  it('401 without a session, 403 for a customer, without store access or without the permission', async () => {
    expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get(url).set('x-role', 'customer')).status).toBe(403);
    expect(
      (await request(app).get(url).set('x-role', 'staff').set('x-deny-store', '1')).status
    ).toBe(403);
    expect((await request(app).get(url).set('x-role', 'staff').set('x-no-perm', '1')).status).toBe(
      403
    );
    expect(orderFind).not.toHaveBeenCalled();
  });

  it('returns a link on the store host that verifies back to this store and this order', async () => {
    const res = await request(app).get(url).set('x-role', 'staff');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const link = res.body.data.url as string;
    expect(link).toMatch(/^https:\/\/nour\.[^/]+\/o\//);
    const { verifyOrderStatusLinkToken } = await import('@api/lib/order-status-link-token');
    expect(verifyOrderStatusLinkToken(link.split('/o/')[1])).toEqual({
      storeId: STORE,
      orderId: O1,
    });
  });

  it('uses the store custom domain when it has one', async () => {
    storeFind.mockResolvedValue({ slug: 'nour', domain: 'shop.nour.com' });
    const res = await request(app).get(url).set('x-role', 'store_admin');
    expect(res.body.data.url).toMatch(/^https:\/\/shop\.nour\.com\/o\//);
  });

  it('an order of another store is a 404 and no link is signed', async () => {
    orderFind.mockResolvedValue(null);
    const res = await request(app).get(url).set('x-role', 'staff');
    expect(res.status).toBe(404);
    expect(orderFind).toHaveBeenCalledWith({
      where: { id: O1, storeId: STORE },
      select: { id: true },
    });
    expect(JSON.stringify(res.body)).not.toContain('/o/');
  });

  it('a signing secret that is not set gives url null, not an error', async () => {
    vi.stubEnv('ORDER_STATUS_LINK_SECRET', '');
    const res = await request(app).get(url).set('x-role', 'staff');
    expect(res.status).toBe(200);
    expect(res.body.data.url).toBeNull();
  });

  it('a non-uuid order id is 400', async () => {
    expect(
      (await request(app).get(`/stores/${STORE}/orders/nope/status-link`).set('x-role', 'staff'))
        .status
    ).toBe(400);
  });
});

describe('mounting', () => {
  it('is mounted under the orders path before the order router', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(
      new URL('../../apps/api/src/routes/index.ts', import.meta.url),
      'utf8'
    );
    const a = src.indexOf(
      "router.use('/stores/:storeId/orders', orderRouteContext, orderStatusLinkRoutes)"
    );
    const b = src.indexOf("router.use('/stores/:storeId/orders', orderRouteContext, orderRoutes)");
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(b);
  });
});
