/**
 * A partial refund made in the provider's dashboard, on a Durable Object store: the DO records it and issues its document, and
 * the API must send the refund event that books it. A replay (or any answer without `partialRefund`) sends nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  paymentWebhook: vi.fn(),
  recordRefundOutsideReturn: vi.fn(async () => undefined),
  applyRefundEffects: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeMoney: async () => ({ paymentWebhook: h.paymentWebhook }),
  storeDb: async () => ({
    order: { findFirst: async () => ({ id: 'o1', orderNumber: 'ORD-1', shippingAddress: {} }) },
  }),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => undefined) }));
vi.mock('@api/lib/customers-cache', async importOriginal => ({
  ...(await importOriginal<object>().catch(() => ({}))),
  invalidateCustomersCache: vi.fn(async () => undefined),
}));
vi.mock('@api/services/order.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  OrderService: {
    recordRefundOutsideReturn: h.recordRefundOutsideReturn,
    applyRefundEffects: h.applyRefundEffects,
  },
}));

const { PaymentService } = await import('@api/services/payment-providers/payment.factory');

const answer = (extra: object) => ({
  outcome: 'applied',
  paymentId: 'p1',
  orderId: 'o1',
  paymentStatus: 'partially_refunded',
  orderStatus: 'delivered',
  alerts: [],
  postCommit: [],
  ...extra,
});
const poll = () =>
  PaymentService.applyPolledRefundOnDo(
    's1',
    { provider: 'paymob', transactionId: 'tx1' },
    { refundId: 'dash_1', status: 'completed', amount: 4000 }
  );

describe('partial refund from the provider on a Durable Object store', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sends the refund event with the provider id and the booked amount, never a whole-order one', async () => {
    h.paymentWebhook.mockResolvedValueOnce(
      answer({ partialRefund: { refundId: 'dash_1', amount: 4000 } })
    );
    await poll();
    expect(h.recordRefundOutsideReturn).toHaveBeenCalledTimes(1);
    expect(h.recordRefundOutsideReturn).toHaveBeenCalledWith(
      's1',
      'o1',
      { providerRefundId: 'dash_1', amount: 4000 },
      { sendNow: true }
    );
    expect(h.applyRefundEffects).not.toHaveBeenCalled();
  });

  it('an answer with no new partial refund sends nothing', async () => {
    h.paymentWebhook.mockResolvedValueOnce(answer({}));
    await poll();
    expect(h.recordRefundOutsideReturn).not.toHaveBeenCalled();
  });
});
