import { beforeEach, describe, expect, it, vi } from 'vitest';
import { partialRefundBody } from '../../lib/partial-refund-response';

// A refund committed but its after-effects (books) failed: the route must say so, not answer a clean success.
const m = vi.hoisted(() => ({ adminPartialRefund: vi.fn() }));
const pass = (_req: unknown, _res: unknown, next: () => void) => next();

vi.mock('../../middleware/auth', () => ({
  authenticate: (_q: unknown, _s: unknown, n: () => void) => n(),
  authorize: () => (_q: unknown, _s: unknown, n: () => void) => n(),
  rejectImpersonated: (_q: unknown, _s: unknown, n: () => void) => n(),
  customerUserId: () => undefined,
}));
vi.mock('../../middleware/store-access', () => ({
  requireStoreAccess: pass,
  checkStoreAccess: async () => ({ ok: true }),
}));
vi.mock('../../middleware/customer-store-match', () => ({ requireCustomerStoreMatch: pass }));
vi.mock('../../middleware/feature-gate', () => ({ requireFeature: () => pass }));
vi.mock('../../middleware/require-mfa', () => ({
  requireMfaEnrolled: pass,
  requireRecentLogin: () => pass,
}));
vi.mock('../../middleware/security', async () => ({
  ...(await import('../../middleware/__tests__/open-limiters.js')).openLimiters,

  exportLimiter: pass,
  adminReadLimiter: pass,
  writeLimiter: pass,
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../middleware/rbac', () => ({
  hasPermission: () => true,
  requirePermission: () => pass,
}));
vi.mock('../../lib/repo-factory', () => ({ storeDb: vi.fn(), storeRepo: vi.fn() }));
vi.mock('../../lib/money-idempotency', () => ({
  idempotencyKeyOf: (h: string | undefined) => h,
  opKey: (scope: string, key: string) => `${scope}:${key}`,
  withIdempotencyKey: async (_s: string, _k: string, fn: () => Promise<unknown>) => ({
    replayed: false,
    value: await fn(),
  }),
}));
vi.mock('../../services/return.service', async () => ({
  ...(await vi.importActual<object>('../../lib/refund-methods')),
  ReturnService: { adminPartialRefund: m.adminPartialRefund, resumeAmountRefund: async () => null },
}));
vi.mock('../../services/order.service', () => ({
  OrderService: {},
  assertValidTransition: vi.fn(),
}));
vi.mock('../../services/invoice.service', () => ({ InvoiceService: {} }));
vi.mock('../../services/payment-providers/payment.factory', () => ({ PaymentService: {} }));
vi.mock('../../services/shipping-carrier.service', () => ({ shippingCarrierService: {} }));
vi.mock('../../services/cod-reconciliation.service', () => ({ codReconciliationService: {} }));
vi.mock('../../lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('../../lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../lib/public-cache', () => ({
  invalidateCached: vi.fn(),
  invalidateCachedPrefix: vi.fn(),
  invalidateStoreProductCaches: vi.fn(),
  invalidateCustomersCache: vi.fn(),
}));
vi.mock('exceljs', () => ({ default: class {} }));

/** The real router's own last handler for POST /:orderId/partial-refund, called with a request that passed the guards. */
async function postPartialRefund(): Promise<unknown> {
  const { default: router } = await import('../order.routes.js');
  const layer = (router as any).stack.find(
    (l: any) => l.route?.path === '/:orderId/partial-refund' && l.route.methods.post
  );
  expect(layer, 'POST /:orderId/partial-refund is registered').toBeTruthy();
  const handler = layer.route.stack.at(-1).handle;
  const req = {
    params: { storeId: 's1', orderId: 'o1' },
    body: {
      items: [{ orderItemId: '00000000-0000-4000-8000-000000000001', quantity: 1 }],
      reason: 'damaged',
      refundMethod: 'cash',
    },
    header: () => 'refund-key-0001',
    headers: {},
    user: { userId: 'u1' },
    ip: '127.0.0.1',
  };
  let body: unknown;
  const res = { json: (b: unknown) => void (body = b) };
  let failed: unknown;
  await handler(req, res, (err: unknown) => void (failed = err));
  expect(failed).toBeUndefined();
  return body;
}

describe('POST /orders/:id/partial-refund response', () => {
  const ret = { id: 'r1', returnNumber: 'RET-1', refundAmount: 12000 };
  beforeEach(() => m.adminPartialRefund.mockReset());

  it('a clean refund has no needsAttention key', () => {
    expect(partialRefundBody(ret, false)).toEqual({
      returnId: 'r1',
      returnNumber: 'RET-1',
      refundAmount: 12000,
      walletAmount: 0,
      replayed: false,
    });
  });
  it('surfaces needsAttention and its reason, also on a replay', () => {
    const flagged = { ...ret, needsAttention: true, attentionReason: 'post_refund_effects_failed' };
    for (const replayed of [false, true])
      expect(partialRefundBody(flagged, replayed)).toMatchObject({
        refundAmount: 12000,
        replayed,
        needsAttention: true,
        attentionReason: 'post_refund_effects_failed',
      });
  });
  it('the ROUTE answers with the flag when the refund committed but its after-effects failed', async () => {
    m.adminPartialRefund.mockResolvedValue({
      ...ret,
      needsAttention: true,
      attentionReason: 'post_refund_effects_failed',
    });
    expect(await postPartialRefund()).toEqual({
      success: true,
      data: {
        returnId: 'r1',
        returnNumber: 'RET-1',
        refundAmount: 12000,
        walletAmount: 0,
        replayed: false,
        needsAttention: true,
        attentionReason: 'post_refund_effects_failed',
      },
    });
    expect(m.adminPartialRefund).toHaveBeenCalledTimes(1);
  });
});
