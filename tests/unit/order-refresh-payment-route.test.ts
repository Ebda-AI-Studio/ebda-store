/**
 * POST /:orderId/refresh-payment-status answers with the ORDER's own reconciled state, never the provider's word
 * for it. Through the REAL route and the REAL `confirmPaymentFromProviderStatus`: only the database, auth, the
 * provider call (external) and the alert / event sinks are doubles.
 *
 * Three cases a merchant acts on:
 *  - the provider says "completed" for LESS than is due: the order stays unpaid (P0 raised), the route must not
 *    say "paid" (the old field did, so a merchant could ship);
 *  - the provider says "expired" / "cancelled" for an order that is already failed: the order is failed;
 *  - the provider is still waiting.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const orderFindFirst = vi.fn();
const getPaymentStatus = vi.fn();
const sendAlert = vi.fn().mockResolvedValue(undefined);
const claimFailed = vi.fn().mockResolvedValue('claimed');
const claimPaid = vi.fn().mockResolvedValue('claimed');
const onDo = { value: false };

vi.mock('@ebda/database', async importOriginal => {
  const prisma = {
    $queryRaw: async () => [],
    payment: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({}) },
    order: {
      update: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue({ status: 'pending' }),
    },
    store: { findUnique: vi.fn().mockResolvedValue({ name: 'Store' }) },
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    prisma,
    hasTenantContext: () => true,
    currentTenantGucs: () => undefined,
    runInTenantContext: (_storeId: string, fn: () => unknown) => fn(),
    withStore: (_id: string, fn: (tx: unknown) => unknown) => fn(prisma),
    Prisma: { PrismaClientKnownRequestError: class PrismaClientKnownRequestError {} },
  };
});

vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeDb: async () => ({ order: { findFirst: (...a: unknown[]) => orderFindFirst(...a) } }),
  storeMoney: async () => (onDo.value ? {} : null),
}));

vi.mock('@api/middleware/auth', () => ({
  rejectImpersonated: (_req: any, _res: any, next: any) => next(),
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-1', role: 'store_admin' };
    next();
  },
  authorize:
    (..._roles: string[]) =>
    (_req: any, _res: any, next: any) =>
      next(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: any, _res: any, next: any) => next(),
  checkStoreAccess: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature:
    (..._args: unknown[]) =>
    (_req: any, _res: any, next: any) =>
      next(),
}));
vi.mock('@api/middleware/rbac', () => ({
  requirePermission:
    (..._args: unknown[]) =>
    (_req: any, _res: any, next: any) =>
      next(),
}));
vi.mock('@api/middleware/security', () => ({
  exportLimiter: (_q: any, _s: any, n: any) => n(),
  adminReadLimiter: (_q: any, _s: any, n: any) => n(),
  auditLog: vi.fn().mockResolvedValue(undefined),
  writeLimiter: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/utils/store-helpers', () => ({ getAuthUser: (req: any) => req.user }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: { getPaymentStatus: (...a: unknown[]) => getPaymentStatus(...a) },
}));
vi.mock('@api/services/alerts.service', () => ({
  sendAlert: (...a: unknown[]) => sendAlert(...a),
}));
vi.mock('@api/services/payment-state-claims', () => ({
  lockPaymentRow: () => Promise.resolve(),
  claimOrderPaid: (...a: unknown[]) => claimPaid(...a),
  claimOrderFailed: (...a: unknown[]) => claimFailed(...a),
}));
vi.mock('@api/services/payment-event.service', () => ({
  recordPaymentEvent: vi.fn().mockResolvedValue(undefined),
  recordPaymentEventForStore: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { send: vi.fn(), createFunction: vi.fn(() => ({})) },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/services/invoice.service', () => ({ InvoiceService: {} }));
vi.mock('@api/config', () => ({ config: {} }));
vi.mock('exceljs', () => ({ default: class {} }));
vi.mock('@api/lib/exports/xlsx', () => ({ neutralizeRowObject: vi.fn() }));

const STORE_ID = '11111111-1111-1111-1111-111111111111';
const ORDER_ID = '22222222-2222-2222-2222-222222222222';
const URL = `/api/v1/stores/${STORE_ID}/orders/${ORDER_ID}/refresh-payment-status`;

let app: Express;

function order(paymentStatus: string) {
  return {
    id: ORDER_ID,
    storeId: STORE_ID,
    orderNumber: 'A-1',
    paymentStatus,
    locale: 'ar',
    payments: [
      {
        id: 'pay_1',
        status: 'pending',
        provider: 'paymob',
        metadata: {},
        amount: 5000,
        currency: 'EGP',
        transactionId: 'tx_1',
      },
    ],
  };
}

function provider(status: string, extra: Record<string, unknown> = {}) {
  getPaymentStatus.mockResolvedValue({
    success: true,
    provider: 'paymob',
    transactionId: 'tx_1',
    invoiceId: 'tx_1',
    status,
    amount: 5000,
    currency: 'EGP',
    ...extra,
  });
}

describe('POST /:orderId/refresh-payment-status answers with the order, not the provider', () => {
  beforeAll(async () => {
    const { default: orderRouter } = await import('@api/routes/order.routes');
    const { errorHandler } = await import('@api/middleware/error-handler');
    app = express();
    app.use(express.json());
    app.use('/api/v1/stores/:storeId/orders', orderRouter);
    app.use(errorHandler);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    onDo.value = false;
    claimFailed.mockResolvedValue('claimed');
    claimPaid.mockResolvedValue('claimed');
  });

  it('underpaid: the provider says completed for less than is due -> the order is NOT paid and the answer says held', async () => {
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('completed', { paidAmount: 3000 });

    const res = await request(app).post(URL).send({});

    expect(res.status).toBe(200);
    expect(res.body.data.orderPaymentStatus).toBe('unpaid');
    expect(res.body.data.paymentHeld).toBe(true);
    expect(res.body.data.statusChanged).toBe(false);
    // the old field is kept for an older app
    expect(res.body.data.paymentStatus).toBe('paid');
    expect(claimPaid).not.toHaveBeenCalled(); // no money write
    expect(sendAlert).toHaveBeenCalledWith(expect.objectContaining({ level: 'p0' }));
  });

  it('already paid and the provider agrees: paid, not held', async () => {
    orderFindFirst.mockResolvedValue(order('paid'));
    provider('completed', { paidAmount: 5000 });

    const res = await request(app).post(URL).send({});

    expect(res.body.data.orderPaymentStatus).toBe('paid');
    expect(res.body.data.paymentHeld).toBe(false);
    expect(res.body.data.statusChanged).toBe(false);
  });

  it.each(['expired', 'cancelled'])(
    '%s on an order that is already failed: the answer says the order is failed',
    async status => {
      orderFindFirst.mockResolvedValue(order('failed'));
      provider(status);

      const res = await request(app).post(URL).send({});

      expect(res.status).toBe(200);
      expect(res.body.data.orderPaymentStatus).toBe('failed');
      expect(res.body.data.providerStatus).toBe(status);
      expect(res.body.data.paymentHeld).toBe(false);
      expect(res.body.data.statusChanged).toBe(false);
      expect(claimFailed).not.toHaveBeenCalled();
    }
  );

  it.each(['expired', 'cancelled'])(
    '%s on an unpaid order: the order turns failed (the one write the reconcile always did)',
    async status => {
      orderFindFirst.mockResolvedValue(order('unpaid'));
      provider(status);

      const res = await request(app).post(URL).send({});

      expect(res.body.data.orderPaymentStatus).toBe('failed');
      expect(res.body.data.statusChanged).toBe(true);
    }
  );

  it.each(['expired', 'cancelled'])(
    '%s on an already failed order of a Durable Object store: failed, not unpaid',
    async status => {
      onDo.value = true;
      orderFindFirst.mockResolvedValue(order('failed'));
      provider(status);

      const res = await request(app).post(URL).send({});

      expect(res.body.data.orderPaymentStatus).toBe('failed');
      expect(res.body.data.statusChanged).toBe(false);
    }
  );

  it('still waiting: unpaid, not held, nothing changed', async () => {
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('pending');

    const res = await request(app).post(URL).send({});

    expect(res.body.data.orderPaymentStatus).toBe('unpaid');
    expect(res.body.data.paymentHeld).toBe(false);
    expect(res.body.data.statusChanged).toBe(false);
  });
});
