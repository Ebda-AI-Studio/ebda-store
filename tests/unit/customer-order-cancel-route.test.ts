/**
 * Ruling T01-CANCEL-1, the ROUTE half: `POST /stores/:storeId/my-orders/:orderId/cancel` is a shopper WRITE, so it sits where the
 * other shopper writes sit (under /stores/:storeId, never /public) behind authenticate -> requireCustomerStoreMatch ->
 * rejectImpersonated -> writeLimiter, with the global csrfProtection in front. The service rules (pending, unpaid, COD only, 404 for
 * another customer's order, idempotent repeat) are pinned in customer-cancel-order.test.ts; this file pins the doors in front of it.
 * Only the token decode (`authenticate`), the limiter, the audit write and the service are faked; csrfProtection,
 * requireCustomerStoreMatch, rejectImpersonated and customerUserId are the real ones.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

const STORE_A = '11111111-1111-4111-8111-111111111111';
const STORE_B = '22222222-2222-4222-8222-222222222222';
const ORDER = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  cancel: vi.fn(),
  audit: vi.fn(async () => undefined),
}));

vi.mock('@api/middleware/auth', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/auth')>()),
  // header-driven identity: `x-user` = JSON of the token payload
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
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/security')>()),
  writeLimiter: (_q: unknown, _s: unknown, next: () => void) => next(),
  auditLog: h.audit,
}));
vi.mock('@api/services/order.service', () => ({ OrderService: { customerCancel: h.cancel } }));

const customer = (storeId: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ userId: 'cust-1', role: 'customer', storeId, ...extra });

async function app() {
  const { default: router } = await import('@api/routes/customer-order.routes');
  const { csrfProtection } = await import('@api/middleware/security');
  const { errorHandler } = await import('@api/middleware/error-handler');
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use('/api/v1', csrfProtection);
  a.use('/api/v1/stores/:storeId/my-orders', router);
  a.use(errorHandler);
  return a;
}
const post = async (
  storeId: string,
  headers: Record<string, string>,
  orderId = ORDER
): Promise<request.Response> =>
  request(await app())
    .post(`/api/v1/stores/${storeId}/my-orders/${orderId}/cancel`)
    .set(headers)
    .send({});

const bearer = { authorization: 'Bearer t' };

beforeEach(() => {
  h.cancel.mockReset();
  h.audit.mockClear();
  h.cancel.mockResolvedValue({ changed: true, status: 'cancelled' });
});

describe('shopper cancel: the doors in front of OrderService.customerCancel', () => {
  it('cross-site: a cookie session from a foreign (merchant) origin with no CSRF token is refused and the order is untouched', async () => {
    const res = await post(STORE_A, {
      origin: 'https://merchant-owned-shop.example',
      cookie: 'token=victim.jwt.value',
      'x-user': customer(STORE_A),
    });
    expect(res.status).toBe(403);
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("another store's customer token on this store's order is a 404 and nothing is cancelled", async () => {
    const res = await post(STORE_A, { ...bearer, 'x-user': customer(STORE_B) });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("the owner's own call cancels once (audited); the repeat is the service's idempotent no-op (changed:false, not audited)", async () => {
    const first = await post(STORE_A, { ...bearer, 'x-user': customer(STORE_A) });
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ changed: true, status: 'cancelled' });
    expect(h.cancel).toHaveBeenCalledWith(STORE_A, ORDER, 'cust-1');
    expect(h.audit).toHaveBeenCalledTimes(1);

    h.cancel.mockResolvedValue({ changed: false, status: 'cancelled' });
    const second = await post(STORE_A, { ...bearer, 'x-user': customer(STORE_A) });
    expect(second.status).toBe(200);
    expect(second.body.data.changed).toBe(false);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it('an impersonated session is refused', async () => {
    const res = await post(STORE_A, {
      ...bearer,
      'x-user': customer(STORE_A, { impersonatedBy: 'admin-1' }),
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('IMPERSONATION_FORBIDDEN');
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('a merchant/admin token is not a customer: refused, nothing cancelled', async () => {
    const res = await post(STORE_A, {
      ...bearer,
      'x-user': JSON.stringify({ userId: 'owner-1', role: 'store_admin', storeId: STORE_A }),
    });
    expect(res.status).toBe(403);
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('a malformed order id is the same 404 as a missing order and never reaches the service', async () => {
    for (const bad of ['not-a-uuid', '1', '%00', `${ORDER}x`]) {
      const res = await post(STORE_A, { ...bearer, 'x-user': customer(STORE_A) }, bad);
      expect(res.status, bad).toBe(404);
      expect(res.body.error.code, bad).toBe('NOT_FOUND');
    }
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('no token: 401 and nothing cancelled', async () => {
    const res = await post(STORE_A, bearer);
    expect(res.status).toBe(401);
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('the service refusals (paid / not COD / already moved on) come back with their own codes and write no audit row', async () => {
    const { AppError } = await import('@api/middleware/error-handler');
    for (const [status, code] of [
      [409, 'ORDER_ALREADY_PAID'],
      [409, 'ORDER_NOT_CANCELLABLE'],
    ] as const) {
      h.cancel.mockRejectedValueOnce(new AppError(status, code, 'no'));
      const res = await post(STORE_A, { ...bearer, 'x-user': customer(STORE_A) });
      expect(res.status).toBe(status);
      expect(res.body.error.code).toBe(code);
    }
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe('where the route lives', () => {
  it('is not mounted under /public and is mounted with tenantContext beside returns', async () => {
    const fs = await import('node:fs');
    const index = fs.readFileSync('apps/api/src/routes/index.ts', 'utf8');
    expect(index).toContain(
      "router.use('/stores/:storeId/my-orders', tenantContext, customerOrderRoutes);"
    );
    const pub = fs.readFileSync('apps/api/src/routes/public.routes.ts', 'utf8');
    expect(pub).not.toMatch(/'\/orders\/:id\/cancel'/);
  });

  it('the storefront on a merchant custom domain may call exactly this path, and a sibling order path stays denied', async () => {
    const { restrictPlatformOnlyOrigins } = await import('@api/middleware/security');
    const run = (path: string) => {
      const res = {
        statusCode: 0,
        status(c: number) {
          this.statusCode = c;
          return this;
        },
        json() {
          return this;
        },
      };
      let passed = false;
      restrictPlatformOnlyOrigins(
        {
          path,
          originalUrl: path,
          url: path,
          headers: { origin: 'https://some-shop.example' },
          method: 'POST',
        } as never,
        res as never,
        () => {
          passed = true;
        }
      );
      return passed;
    };
    expect(run(`/api/v1/stores/${STORE_A}/my-orders/${ORDER}/cancel`)).toBe(true);
    expect(run(`/api/v1/stores/${STORE_A}/orders/${ORDER}/status`)).toBe(false);
  });
});
