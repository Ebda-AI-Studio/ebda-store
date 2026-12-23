/**
 * PAID-MAIL-ONCE-1222: the shopper's "payment received" mail goes out exactly once for every paid order (paid online, by
 * InstaPay, or cash once marked paid), never for an unpaid one. Two jobs can send it (order/created, and the status fan-out at
 * Confirmed): they share one marker on the order.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  const markers = new Set<string>();
  const key = (a: { orderId: string; marker: string }) => `${a.orderId}:${a.marker}`;
  return {
    markers,
    order: {} as Record<string, unknown>,
    notified: false,
    operational: true,
    sendPaymentSuccess: vi.fn(),
    sendOrderConfirmation: vi.fn(),
    money: {
      orderNotifyClaim: async () => {
        const claimed = !h.notified;
        h.notified = true;
        return { claimed };
      },
      statusFanoutClaim: async () => ({ claimed: true }),
      statusFanoutComplete: async () => ({ completed: true }),
      markerClaim: async (a: { orderId: string; marker: string }) => {
        const claimed = !markers.has(key(a));
        markers.add(key(a));
        return { claimed };
      },
      markerRelease: async (a: { orderId: string; marker: string }) => ({
        released: markers.delete(key(a)) ? 1 : 0,
      }),
    },
  };
});

vi.mock('@api/lib/store-operational', async orig => ({
  isPaidForReceipt: (await orig<typeof import('@api/lib/store-operational')>()).isPaidForReceipt,
  storeOperational: async () => h.operational,
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeMoney: async () => h.money,
  storeDb: async () => ({ order: { findUnique: async () => h.order } }),
}));
vi.mock('@api/lib/jobs/store-db', () => ({
  withStoreDb: async () => ({ name: 'Shop', settings: {} }),
  runInStoreCtx: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/customer-directory', () => ({
  customerRow: async () => null,
  isLiveCustomer: () => true,
}));
vi.mock('@ebda/database', () => ({ prisma: {}, runInTenantContext: vi.fn(), withStore: vi.fn() }));
vi.mock('@api/services/email.service', () => ({
  EmailService: {
    sendPaymentSuccess: h.sendPaymentSuccess,
    sendOrderConfirmation: h.sendOrderConfirmation,
  },
}));
vi.mock('@api/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn(async () => undefined) },
}));
vi.mock('@api/services/onesignal.service', () => ({
  OneSignalService: {
    notifyAdminsOfOrder: vi.fn(async () => undefined),
    notifyOrdersAppOfOrder: vi.fn(async () => undefined),
  },
}));
vi.mock('@api/services/loyalty.service', () => ({ LoyaltyService: {} }));
vi.mock('@api/services/affiliate.service', () => ({ affiliateService: {} }));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    createFunction: vi.fn((_o: unknown, handler: unknown) => ({ handler })),
    send: vi.fn(async () => undefined),
  },
}));
vi.mock('@api/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { orderCreated } from '@api/lib/inngest/functions/order-created';
import { failedStepText } from '@api/lib/paid-mail';
import { handleOrderStatusChanged } from '@api/lib/inngest/functions/order-status-changed';

/**
 * One run of a Workflow: a finished step's result is kept in `saved` and never run again. A run stopped at `cutAt` runs
 * nothing after it (the Worker is gone); the same run resumed is a new step over the same `saved`.
 */
function runOf(saved = new Map<string, unknown>(), cutAt?: string) {
  let stopped = false;
  return {
    run: async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
      stopped ||= id === cutAt;
      if (stopped) throw new Error('worker stopped');
      if (saved.has(id)) return saved.get(id) as T;
      const value = await fn();
      saved.set(id, value);
      return value;
    },
  };
}
const announce = (paymentMethod: string, step = runOf()) =>
  (orderCreated as unknown as { handler: (a: unknown) => Promise<unknown> }).handler({
    event: { name: 'order/created', data: { orderId: 'o1', storeId: 's1', paymentMethod } },
    step,
  });
const confirm = (step = runOf()) => handleOrderStatusChanged('o1', 's1', 'confirmed', false, step);

const order = (paymentStatus: string, status = 'pending') => ({
  id: 'o1',
  storeId: 's1',
  customerId: null,
  orderNumber: 'ORD-1',
  status,
  paymentStatus,
  locale: 'en',
  currency: 'EGP',
  total: 5000,
  subtotal: 4500,
  tax: 0,
  shipping: 500,
  items: [{ productName: 'Widget', quantity: 1, price: 4500 }],
  appliedPromotion: null,
  shippingAddress: { firstName: 'Sam', lastName: 'B', email: 'buyer@example.test', country: 'EG' },
});

beforeEach(() => {
  h.markers.clear();
  h.notified = false;
  h.operational = true;
  h.sendPaymentSuccess.mockReset().mockResolvedValue(undefined);
  h.sendOrderConfirmation.mockReset().mockResolvedValue(undefined);
});

describe('PAID-MAIL-ONCE-1222', () => {
  it.each(['paymob', 'instapay', 'wallet'])('paid by %s: exactly one', async method => {
    h.order = order('paid', 'confirmed');
    await announce(method);
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
    expect(h.sendPaymentSuccess).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ orderNumber: 'ORD-1', customerEmail: 'buyer@example.test' }),
      'en'
    );
  });

  it('cash not paid yet: none, when announced and when confirmed', async () => {
    h.order = order('unpaid');
    await announce('cod');
    await confirm();
    expect(h.sendPaymentSuccess).not.toHaveBeenCalled();
  });

  it('the event twice: one', async () => {
    h.order = order('paid', 'confirmed');
    await announce('paymob');
    await announce('paymob');
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
  });

  it('announced unpaid, paid later: one, and the confirmation is not sent again', async () => {
    h.order = order('unpaid');
    await announce('cod');
    h.order = order('paid', 'confirmed');
    await announce('cod');
    await announce('cod');
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
    expect(h.sendOrderConfirmation).toHaveBeenCalledTimes(1);
  });

  it('paid, then Confirmed: no second', async () => {
    h.order = order('paid');
    await announce('cod');
    await confirm();
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
  });

  it('Confirmed first, then the paid announcement: no second', async () => {
    h.order = order('paid', 'confirmed');
    await confirm();
    await announce('cod');
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
  });

  it('order/created stopped at the send, then resumed: the claim it holds still sends, once', async () => {
    h.order = order('paid', 'confirmed');
    const saved = new Map<string, unknown>();
    await expect(announce('paymob', runOf(saved, 'send-payment-received'))).rejects.toThrow();
    expect(h.sendPaymentSuccess).not.toHaveBeenCalled();
    await announce('paymob', runOf(saved));
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
  });

  it('the Confirmed job stopped at the send, then resumed: once', async () => {
    h.order = order('paid', 'confirmed');
    const saved = new Map<string, unknown>();
    await expect(confirm(runOf(saved, 'email-payment-success'))).rejects.toThrow();
    expect(h.sendPaymentSuccess).not.toHaveBeenCalled();
    await confirm(runOf(saved));
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
  });

  it('the send retries are spent: the marker is given back, the job fails, and a replay sends', async () => {
    h.order = order('paid', 'confirmed');
    h.sendPaymentSuccess.mockRejectedValueOnce(new Error('queue down'));
    // the alert carries the message only: it names the order and the one run to restart
    await expect(announce('paymob')).rejects.toThrow(
      /order o1: restart this order's order-created-fanout run only/
    );
    expect(h.markers.size).toBe(0);
    await announce('paymob');
    await announce('paymob');
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(2);
  });

  it('the queue fails at Confirmed: the mail is not marked as sent', async () => {
    h.order = order('paid', 'confirmed');
    h.sendPaymentSuccess.mockRejectedValueOnce(new Error('queue down'));
    await expect(confirm()).rejects.toThrow(/order o1: restart this order's order-created-fanout/);
    await announce('paymob');
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(2);
  });

  it("an address inside a step's error is not in the alert text, the order id is", () => {
    const orderId = '12345678-4123-8123-9123-123456789012';
    const text = failedStepText(
      [{ status: 'rejected', reason: new Error(`550 shopper@example.com, order ${orderId}`) }],
      orderId
    );
    expect(text).not.toContain('shopper@example.com');
    expect(text).toContain(orderId);
  });

  it('a suspended store still sends it: it is a receipt (SUSPEND-OUT-1b)', async () => {
    h.operational = false;
    h.order = order('paid', 'confirmed');
    await announce('paymob');
    expect(h.sendPaymentSuccess).toHaveBeenCalledTimes(1);
  });

  it.each(['cancelled', 'refunded'])('a %s order: none', async status => {
    h.order = order('paid', status);
    await announce('paymob');
    expect(h.sendPaymentSuccess).not.toHaveBeenCalled();
  });
});
