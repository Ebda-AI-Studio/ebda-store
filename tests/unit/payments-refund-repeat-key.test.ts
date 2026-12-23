/**
 * POST /payments/refund takes an Idempotency-Key, as the order refund does (#628). It sent none to the claim and did not
 * ask for one, so a repeated partial refund (a timeout, a second caller) went to the provider again.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  paymentFindFirst: vi.fn(),
  paymentFindUnique: vi.fn(),
  auditLog: vi.fn(),
  sendAlert: vi.fn(),
  refund: vi.fn(),
  recordPaymentEvent: vi.fn(),
  resolve: vi.fn(),
}));

// the SET NX client withIdempotencyKey uses (#628), as an in-memory double
const kv = new Map<string, string>();
vi.mock('@api/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    getClient: () => ({
      set: async (k: string, v: string, ...rest: unknown[]) => {
        if (rest.includes('NX') && kv.has(k)) return null;
        kv.set(k, v);
        return 'OK';
      },
      get: async (k: string) => kv.get(k) ?? null,
      del: async (k: string) => (kv.delete(k) ? 1 : 0),
    }),
  },
}));

vi.mock('@ebda/database', () => ({
  prisma: {
    payment: {
      findFirst: (...a: unknown[]) => h.paymentFindFirst(...a),
      findUnique: (...a: unknown[]) => h.paymentFindUnique(...a),
    },
  },
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  withStore: (_s: string, fn: () => unknown) => fn(),
}));
// The store comes from the provider reference through a definer (strict RLS hides a contextless read).
vi.mock('@api/lib/definer', () => ({
  getOrderStoreId: vi.fn(),
  getPaymentStoreId: vi.fn(),
  resolvePaymentEventsStore: vi.fn(),
  resolveStoreFromWebhookRef: (...a: unknown[]) => h.resolve(...a),
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/auth', () => ({
  authorize: () => (_q: any, _s: any, n: any) => n(),
  rejectImpersonated: (_req: any, _res: any, next: any) => next(),
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'u1', role: 'super_admin' };
    next();
  },
  optionalAuthenticate: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/rbac', () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  paymentLimiter: (_req: any, _res: any, next: any) => next(),
  instapayReadLimiter: (_req: any, _res: any, next: any) => next(),
  uploadLimiter: (_req: any, _res: any, next: any) => next(),
  dailyUploadLimiter: (_req: any, _res: any, next: any) => next(),
  auditLog: (...a: unknown[]) => h.auditLog(...a),
  auditLogStrict: (...a: unknown[]) => h.auditLog(...a),
}));
vi.mock('@api/services/alerts.service', () => ({
  sendAlert: (...a: unknown[]) => h.sendAlert(...a),
}));
vi.mock('@api/utils/store-helpers', () => ({ getAuthUser: (req: any) => req.user }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: { refund: (...a: unknown[]) => h.refund(...a) },
}));
// the route appends through `recordPaymentEventForStore` (a Durable Object store's timeline is in its DO; Postgres joins the scope)
vi.mock('@api/services/payment-event.service', () => ({
  recordPaymentEvent: (...a: unknown[]) => h.recordPaymentEvent(...a),
  recordPaymentEventForStore: (...a: unknown[]) => h.recordPaymentEvent(...a),
}));
vi.mock('@api/services/order.service', () => ({ OrderService: {} }));
vi.mock('@api/config', () => ({ config: {} }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let app: Express;
beforeAll(async () => {
  const { default: router } = await import('@api/routes/payment.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use(express.json());
  app.use('/api/v1/payments', router);
  app.use(errorHandler);
});
afterEach(() => vi.clearAllMocks());
beforeEach(() => {
  h.auditLog.mockResolvedValue(undefined);
  h.sendAlert.mockResolvedValue(undefined);
  h.recordPaymentEvent.mockResolvedValue(undefined);
  h.resolve.mockResolvedValue('s1');
});

const row = {
  id: 'pay_1',
  orderId: 'order_1',
  status: 'completed',
  provider: 'paymob',
  amount: 5000,
  refundedAmount: 0,
  order: { id: 'order_1', storeId: 's1' },
};
const post = (key?: string) => {
  const req = request(app).post('/api/v1/payments/refund');
  if (key) req.set('Idempotency-Key', key);
  return req.send({ transactionId: 'txn_1', amount: 2000 });
};
const attemptKey = (call: number) =>
  (h.refund.mock.calls[call]?.[0] as { attemptKey?: string }).attemptKey;

describe('POST /payments/refund — one intent, one refund', () => {
  beforeEach(() => {
    kv.clear();
    h.paymentFindFirst.mockResolvedValue(row);
    h.paymentFindUnique.mockResolvedValue({ status: 'partially_refunded' });
    h.refund.mockResolvedValue({ transactionId: 'txn_1', refundId: 'rf_1', amount: 2000 });
  });

  it('refuses a request without a key: no money moves', async () => {
    const res = await post();
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(h.refund).not.toHaveBeenCalled();
  });

  it('the same key again gets the first answer, with one refund', async () => {
    const first = await post('attempt-0001');
    const second = await post('attempt-0001');
    expect(second.body).toEqual(first.body);
    expect(h.refund).toHaveBeenCalledTimes(1);
  });

  it('a new key is a new partial refund, and the claim carries a key of its own', async () => {
    await post('attempt-0001');
    await post('attempt-0002');
    expect(h.refund).toHaveBeenCalledTimes(2);
    expect(attemptKey(0)).toMatch(/^payments-refund:txn_1:/);
    expect(attemptKey(1)).not.toBe(attemptKey(0));
  });
});
