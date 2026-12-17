/**
 * #763 — the daily auto-cancel sweep rescues an order the provider reports
 * paid by confirming it through `confirmPaymentFromProviderStatus`. If the
 * order left `pending` after the sweep's query (a merchant cancelled it, or
 * another path confirmed it and moved it on), that confirm is a backwards
 * transition and throws AppError(400, INVALID_STATUS_TRANSITION). The throw
 * escaped the reconcile step, so Inngest retried a request that can never
 * succeed, the whole sweep failed (every later order went unprocessed) and a
 * non-actionable P1 fired. A terminal 4xx is now a skip; anything else still
 * throws.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppError } from '@api/middleware/error-handler';

const h = vi.hoisted(() => ({
  handler: undefined as undefined | ((ctx: { step: unknown }) => Promise<unknown>),
  findMany: vi.fn(),
  getPaymentStatus: vi.fn(),
  updateStatus: vi.fn(),
  confirm: vi.fn(),
  sendAlert: vi.fn(),
  recordPaymentEvent: vi.fn(),
  applyCaptured: vi.fn(),
  warn: vi.fn(),
  onDo: { value: false },
}));

vi.mock('@ebda/database', async () =>
  (await import('./helpers/database-mock')).databaseMock({
    prisma: { order: { findMany: h.findMany } },
  })
);
vi.mock('@api/lib/inngest/client', () => ({
  inngest: {
    createFunction: vi.fn((_cfg: unknown, fn: typeof h.handler) => {
      h.handler = fn;
      return {};
    }),
  },
}));
vi.mock('@api/services/order.service', () => ({
  OrderService: { updateStatus: h.updateStatus },
}));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: {
    getPaymentStatus: h.getPaymentStatus,
    applyCapturedStatusOnDo: h.applyCaptured,
  },
}));
vi.mock('@api/services/payment-confirm.service', () => ({
  confirmPaymentFromProviderStatus: h.confirm,
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.sendAlert }));
vi.mock('@api/services/payment-event.service', () => ({
  recordPaymentEventForStore: h.recordPaymentEvent,
}));
// a Postgres store by default (no Durable Object money client); a test flips onDo
vi.mock('@api/lib/repo-factory', () => ({ storeMoney: async () => (h.onDo.value ? {} : null) }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: h.warn, error: vi.fn() },
}));

await import('@api/lib/inngest/functions/order-auto-cancel-unpaid');

const gatewayOrder = (id: string, metadata: Record<string, unknown> = {}) => ({
  id,
  storeId: 's1',
  orderNumber: id,
  paymentStatus: 'unpaid',
  locale: 'en',
  payments: [
    {
      id: `p-${id}`,
      status: 'pending',
      provider: 'kashier',
      metadata,
      amount: 1000,
      currency: 'EGP',
      transactionId: `tx-${id}`,
    },
  ],
});

const step = { run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn() };

beforeEach(() => {
  vi.clearAllMocks();
  h.onDo.value = false;
  process.env.AUTO_CANCEL_RECONCILE_THROTTLE_MS = '0';
  h.findMany.mockResolvedValue([gatewayOrder('o1'), gatewayOrder('o2')]);
  h.getPaymentStatus.mockResolvedValue({ status: 'completed' });
  h.updateStatus.mockResolvedValue(undefined);
  h.sendAlert.mockResolvedValue(undefined);
  h.recordPaymentEvent.mockResolvedValue(undefined);
});

describe('order-auto-cancel-unpaid — stale confirm on a paid order (#763)', () => {
  it('skips an order that moved on and keeps sweeping the rest', async () => {
    h.confirm
      .mockRejectedValueOnce(
        new AppError(
          400,
          'INVALID_STATUS_TRANSITION',
          'Cannot transition from cancelled to confirmed'
        )
      )
      .mockResolvedValueOnce({ paymentStatus: 'paid', statusChanged: true });

    const r = await h.handler!({ step });

    expect(h.confirm).toHaveBeenCalledTimes(2); // o2 was still processed
    // issue 2134: a stale confirm is its OWN outcome, never a "provider
    // unreachable" skip.
    expect(r).toMatchObject({
      scanned: 2,
      rescued: 1,
      skipped: 0,
      staleConfirmed: 1,
      cancelled: 0,
    });
    expect(h.updateStatus).not.toHaveBeenCalled(); // a paid order is never auto-cancelled
  });

  // issue 2136 / issue 2143 — captured money on a terminal order pages P1 by
  // name and leaves a durable trace on the order's payment timeline.
  it('pages a dedicated P1 naming the order and records a reconciliation event', async () => {
    h.findMany.mockResolvedValue([gatewayOrder('o1')]);
    h.confirm.mockRejectedValueOnce(
      new AppError(
        400,
        'INVALID_STATUS_TRANSITION',
        'Cannot transition from cancelled to confirmed'
      )
    );

    await h.handler!({ step });

    const alert = h.sendAlert.mock.calls
      .map(
        c =>
          c[0] as {
            level: string;
            source: string;
            context: {
              orders: Array<{ orderId: string; paymentId: string; transactionId: string }>;
            };
          }
      )
      .find(a => a.source === 'order.auto_cancel.captured_on_terminal_order');
    expect(alert?.level).toBe('p1');
    expect(alert?.context.orders).toEqual([
      expect.objectContaining({ orderId: 'o1', paymentId: 'p-o1', transactionId: 'tx-o1' }),
    ]);
    // The "provider could not be reached" alert must not claim this order.
    expect(
      h.sendAlert.mock.calls.some(
        c => (c[0] as { source: string }).source === 'order.auto_cancel.reconciliation'
      )
    ).toBe(false);
    expect(h.recordPaymentEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'p-o1',
        eventType: 'reconciliation',
        details: expect.objectContaining({ reason: 'provider_paid_on_terminal_order' }),
      })
    );
  });

  // issue 2137 — only INVALID_STATUS_TRANSITION is terminal. Any other 4xx
  // would leave the order pending and be re-skipped every night.
  it('rethrows a 4xx AppError that is NOT the stale transition (control)', async () => {
    h.confirm.mockRejectedValueOnce(new AppError(409, 'SOMETHING_ELSE', 'other client error'));
    await expect(h.handler!({ step })).rejects.toThrow('other client error');
  });

  it('still throws a non-terminal error so Inngest retries it (control)', async () => {
    h.confirm.mockRejectedValueOnce(new Error('connection reset'));
    await expect(h.handler!({ step })).rejects.toThrow('connection reset');
  });

  it('still throws a 5xx AppError (control)', async () => {
    h.confirm.mockRejectedValueOnce(new AppError(503, 'UPSTREAM', 'db unavailable'));
    await expect(h.handler!({ step })).rejects.toThrow('db unavailable');
  });
});

// the sweep counts a HELD payment and a no-change answer as what they are, never as "rescued"
describe('order-auto-cancel-unpaid: held and unchanged are not rescued', () => {
  it('Postgres: a payment held for its amount is counted held, not rescued, and is not cancelled', async () => {
    h.findMany.mockResolvedValue([gatewayOrder('o1')]);
    h.confirm.mockResolvedValueOnce({ paymentStatus: 'unpaid', statusChanged: false });
    const r = await h.handler!({ step });
    expect(r).toMatchObject({ rescued: 0, held: 1, unchanged: 0, cancelled: 0 });
    expect(h.updateStatus).not.toHaveBeenCalled();
  });

  it('Durable Object: held and replayed answers are counted as themselves, applied is rescued', async () => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([gatewayOrder('o1'), gatewayOrder('o2'), gatewayOrder('o3')]);
    h.applyCaptured
      .mockResolvedValueOnce({ outcome: 'held', orderId: 'o1' })
      .mockResolvedValueOnce({ outcome: 'replayed', orderId: 'o2' })
      .mockResolvedValueOnce({ outcome: 'applied', orderId: 'o3' });
    const r = await h.handler!({ step });
    expect(r).toMatchObject({ rescued: 1, held: 1, unchanged: 1, cancelled: 0 });
    expect(h.updateStatus).not.toHaveBeenCalled();
  });
});

// a HELD payment (a signed message said money was taken) is never cancelled by the sweep, whatever the gateway answers
describe('order-auto-cancel-unpaid: a held payment is not cancelled and shows every night', () => {
  const heldOrder = (id: string) => gatewayOrder(id, { amountMismatch: true, paidAmount: 4000 });

  it.each(['pending', 'failed', 'expired', 'cancelled'])(
    'a %s answer for a held payment: not cancelled, counted held',
    async status => {
      h.findMany.mockResolvedValue([heldOrder('o1')]);
      h.getPaymentStatus.mockResolvedValue({ status });
      const r = await h.handler!({ step });
      expect(h.updateStatus).not.toHaveBeenCalled();
      expect(r).toMatchObject({ held: 1, cancelled: 0, rescued: 0 });
    }
  );

  it('the same answer for a payment that is NOT held still cancels (control)', async () => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([gatewayOrder('o1')]);
    h.getPaymentStatus.mockResolvedValue({ status: 'expired' });
    const r = await h.handler!({ step });
    expect(h.updateStatus).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ held: 0, cancelled: 1 });
  });

  it('Durable Object: a REPLAYED answer for a held payment is still counted held (every night)', async () => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([heldOrder('o1')]);
    h.applyCaptured.mockResolvedValue({ outcome: 'replayed', orderId: 'o1' });
    const r = await h.handler!({ step });
    expect(r).toMatchObject({ held: 1, unchanged: 0, rescued: 0 });
  });

  it('"RESCUED" is logged only for an order the answer settled', async () => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([heldOrder('o1'), gatewayOrder('o2'), gatewayOrder('o3')]);
    h.applyCaptured
      .mockResolvedValueOnce({ outcome: 'held', orderId: 'o1' })
      .mockResolvedValueOnce({ outcome: 'replayed', orderId: 'o2' })
      .mockResolvedValueOnce({ outcome: 'applied', orderId: 'o3' });
    await h.handler!({ step });
    const rescuedLogs = h.warn.mock.calls.filter(c => String(c[1]).includes('RESCUED'));
    expect(rescuedLogs).toHaveLength(1);
    expect(rescuedLogs[0]![0]).toMatchObject({ orderId: 'o3' });
  });
});
