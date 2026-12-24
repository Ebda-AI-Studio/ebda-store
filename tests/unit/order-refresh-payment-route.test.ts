/**
 * POST /:orderId/refresh-payment-status answers from the confirm service's OWN result, never from the provider's word
 * for it: a payment HELD for its amount answers unpaid, not "paid". Through the REAL route and the REAL
 * `confirmPaymentFromProviderStatus`; only the database, auth, the provider call (external), the Durable Object engine
 * (its own workerd tests) and the alert / event sinks are doubles.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const orderFindFirst = vi.fn();
const getPaymentStatus = vi.fn();
const applyPolledStatusOnDo = vi.fn();
const sendAlert = vi.fn().mockResolvedValue(undefined);
const claimFailed = vi.fn().mockResolvedValue('claimed');
const claimPaid = vi.fn().mockResolvedValue('claimed');
const onDo = { value: true }; // the production runtime: every store is on its Durable Object

vi.mock('@ebda/database', async importOriginal => {
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    prisma: {},
    hasTenantContext: () => true,
    currentTenantGucs: () => undefined,
    runInTenantContext: (_storeId: string, fn: () => unknown) => fn(),
    withStore: (_id: string, fn: (tx: unknown) => unknown) => fn({}),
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
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  exportLimiter: (_q: any, _s: any, n: any) => n(),
  adminReadLimiter: (_q: any, _s: any, n: any) => n(),
  auditLog: vi.fn().mockResolvedValue(undefined),
  writeLimiter: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/utils/store-helpers', () => ({ getAuthUser: (req: any) => req.user }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: {
    getPaymentStatus: (...a: unknown[]) => getPaymentStatus(...a),
    applyPolledStatusOnDo: (...a: unknown[]) => applyPolledStatusOnDo(...a),
  },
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

describe('POST /:orderId/refresh-payment-status answers from the confirm service', () => {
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
    onDo.value = true;
  });

  it('Durable Object store, payment HELD for its amount: the answer says unpaid, never paid', async () => {
    onDo.value = true;
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('completed'); // the gateway states no amount
    applyPolledStatusOnDo.mockResolvedValue({
      outcome: 'held',
      orderId: ORDER_ID,
      paymentStatus: 'pending',
    });

    const res = await request(app).post(URL).send({});

    expect(res.status).toBe(200);
    expect(applyPolledStatusOnDo).toHaveBeenCalledTimes(1);
    expect(res.body.data).toMatchObject({ paymentStatus: 'unpaid', statusChanged: false });
  });

  it('Durable Object store, the amount due is stated and the payment is settled: paid, changed', async () => {
    onDo.value = true;
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('completed', { paidAmount: 5000, paidCurrency: 'EGP' });
    applyPolledStatusOnDo.mockResolvedValue({
      outcome: 'applied',
      orderId: ORDER_ID,
      paymentStatus: 'completed',
    });

    const res = await request(app).post(URL).send({});

    expect(res.body.data).toMatchObject({ paymentStatus: 'paid', statusChanged: true });
  });

  it('Durable Object store, a replay or nothing to apply: unpaid, nothing changed', async () => {
    onDo.value = true;
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('completed');
    applyPolledStatusOnDo.mockResolvedValue({
      outcome: 'replayed',
      orderId: ORDER_ID,
      paymentStatus: 'pending',
    });

    const res = await request(app).post(URL).send({});

    expect(res.body.data).toMatchObject({ paymentStatus: 'unpaid', statusChanged: false });
  });

  it('the staff id of whoever pressed Refresh goes to the poll (it lands on the payment event)', async () => {
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('completed');
    applyPolledStatusOnDo.mockResolvedValue({
      outcome: 'held',
      orderId: ORDER_ID,
      paymentStatus: 'pending',
    });

    await request(app).post(URL).send({});

    expect(applyPolledStatusOnDo.mock.calls[0]![3]).toMatchObject({ status: 'completed' });
    expect(applyPolledStatusOnDo.mock.calls[0]![4]).toBe('admin_refresh');
    expect(applyPolledStatusOnDo.mock.calls[0]![5]).toBe('admin-1');
  });

  it.each(['failed', 'refunded'])(
    'an order already %s and a failed answer: the answer says that, not "unpaid"',
    async state => {
      orderFindFirst.mockResolvedValue(order(state));
      provider('expired');

      const res = await request(app).post(URL).send({});

      expect(applyPolledStatusOnDo).not.toHaveBeenCalled();
      expect(res.body.data).toMatchObject({ paymentStatus: state, statusChanged: false });
    }
  );

  it('still waiting at the gateway: unpaid, nothing changed', async () => {
    orderFindFirst.mockResolvedValue(order('unpaid'));
    provider('pending');

    const res = await request(app).post(URL).send({});

    expect(res.body.data).toMatchObject({
      providerStatus: 'pending',
      paymentStatus: 'unpaid',
      statusChanged: false,
    });
  });
});
