/**
 * Row 3437: a full InstaPay refund recorded by hand on a Durable Object store sent the customer no refund mail. The record
 * section marks the payment `refunded` BEFORE the order status flips, so the flip saw nothing captured and asked for no
 * notification. `moneyJustRecorded` is that caller saying the money was captured and has just gone back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  before: {} as Record<string, unknown>,
  refundBook: vi.fn(async () => ({ replayed: false })),
  send: vi.fn(async (_event: unknown) => undefined),
}));

// the real module keeps the enums the services read while loading; only the client and tenant helpers are stand-ins
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/database')>()),
  ...(await import('./helpers/database-mock')).databaseMock({ prisma: {} }),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/repo-factory')>()),
  storeMoney: async () => ({ refundBook: h.refundBook }),
  storeDb: async () => ({ order: { findFirst: async () => h.before } }),
}));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { send: h.send, createFunction: vi.fn(() => ({})) },
}));
vi.mock('@api/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/public-cache')>()),
  invalidateCustomersCache: async () => undefined,
}));
vi.mock('@api/services/payment-providers/payment.factory', () => ({ PaymentService: {} }));

import { OrderService } from '@api/services/order.service';

// what the flip reads on the Durable Object after the InstaPay record section has run
const recorded = {
  status: 'confirmed',
  paymentStatus: 'refunded',
  customerId: null,
  orderNumber: 'ORD-1',
  payments: [{ status: 'refunded' }],
};
// made anew for each case: the shared setup restores every spy after a case
const spyOnEffects = () =>
  vi.spyOn(OrderService, 'applyRefundEffects').mockResolvedValue(undefined);
let effects: ReturnType<typeof spyOnEffects>;

describe('a full refund whose money was recorded just before the status flip', () => {
  beforeEach(() => {
    h.send.mockClear();
    effects = spyOnEffects();
    h.before = { ...recorded };
  });

  const flip = (moneyJustRecorded?: boolean) =>
    OrderService.updateStatus('s1', 'o1', 'refunded', { moneyJustRecorded });
  const statusEvents = () => h.send.mock.calls.map(c => c[0] as { data: Record<string, unknown> });

  it('asks for the customer notification, once', async () => {
    await flip(true);
    expect(effects).toHaveBeenCalledTimes(1);
    expect(effects).toHaveBeenCalledWith('s1', 'o1', { fireRefundNotification: true });
    expect(statusEvents()[0].data.hadCapturedPayment).toBe(true);
  });

  it('also for an order cancelled while paid, which is not an unpaid order', async () => {
    h.before = { ...recorded, status: 'cancelled' };
    await flip(true);
    expect(effects).toHaveBeenCalledWith('s1', 'o1', { fireRefundNotification: true });
  });

  it('a status change by hand on the same snapshot still notifies nobody', async () => {
    await flip();
    expect(effects).toHaveBeenCalledWith('s1', 'o1', { fireRefundNotification: false });
  });
});
