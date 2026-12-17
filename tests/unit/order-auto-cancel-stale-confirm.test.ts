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
  queryRaw: vi.fn(),
  onDo: { value: false },
}));

vi.mock('@ebda/database', async () =>
  (await import('./helpers/database-mock')).databaseMock({
    prisma: { order: { findMany: h.findMany }, $queryRaw: h.queryRaw },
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

// The sweep read the hold with its list. A short capture that lands between that read and the cancel holds the payment; the
// cancel itself must refuse it (decided where the cancel is written), and the order is counted held, never failed.
describe('order-auto-cancel-unpaid: a hold that lands after the list read', () => {
  it('Durable Object: the cancel asks the store to refuse a held payment; a refusal is counted held', async () => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([gatewayOrder('o1')]);
    h.getPaymentStatus.mockResolvedValue({ status: 'expired' });
    h.updateStatus.mockRejectedValueOnce(
      Object.assign(new Error('held'), { code: 'ORDER_PAYMENT_HELD' })
    );
    const r = await h.handler!({ step });
    expect(h.updateStatus).toHaveBeenCalledWith(
      's1',
      'o1',
      'cancelled',
      expect.objectContaining({ unpaidOnly: true, unlessCod: true, unlessHeld: true })
    );
    expect(r).toMatchObject({ held: 1, cancelled: 0, failed: 0 });
  });

  it('Postgres: the locked re-read sees the hold and does not cancel', async () => {
    h.findMany.mockResolvedValue([gatewayOrder('o1')]);
    h.getPaymentStatus.mockResolvedValue({ status: 'expired' });
    h.queryRaw.mockResolvedValueOnce([
      { status: 'pending', payment_status: 'unpaid', has_cod: false, has_held: true },
    ]);
    const r = await h.handler!({ step });
    expect(h.updateStatus).not.toHaveBeenCalled();
    expect(r).toMatchObject({ held: 1, cancelled: 0, failed: 0 });
  });

  it('Postgres: no hold on the locked re-read still cancels (control)', async () => {
    h.findMany.mockResolvedValue([gatewayOrder('o1')]);
    h.getPaymentStatus.mockResolvedValue({ status: 'expired' });
    h.queryRaw.mockResolvedValueOnce([
      { status: 'pending', payment_status: 'unpaid', has_cod: false, has_held: false },
    ]);
    const r = await h.handler!({ step });
    expect(h.updateStatus).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ held: 0, cancelled: 1 });
  });
});

// A held payment the gateway says it gave back in full is no longer money we hold: the order is abandoned as any other
// (main cancelled it). Anything less than the recorded amount, or no refunded figure, stays held for a person.
describe('order-auto-cancel-unpaid: a held payment refunded at the gateway', () => {
  const heldOrder = (id: string) =>
    gatewayOrder(id, { amountMismatch: true, paidAmount: 4000, paidCurrency: 'EGP' });

  it('refunded in full (refunded >= the recorded paid amount): released and cancelled, with a trace on the payment', async () => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([heldOrder('o1')]);
    h.getPaymentStatus.mockResolvedValue({ status: 'refunded', refundedAmount: 4000 });
    const r = await h.handler!({ step });
    expect(r).toMatchObject({ held: 0, cancelled: 1 });
    // the hold was answered by the refund: the cancel must not be refused for it
    expect(h.updateStatus).toHaveBeenCalledWith(
      's1',
      'o1',
      'cancelled',
      expect.not.objectContaining({ unlessHeld: true })
    );
    expect(h.recordPaymentEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'p-o1',
        details: expect.objectContaining({ reason: 'held_payment_refunded_released' }),
      })
    );
  });

  it.each([
    [
      'partially refunded, less than recorded',
      { status: 'partially_refunded', refundedAmount: 1000 },
    ],
    ['refunded with no refunded figure', { status: 'refunded' }],
  ])('%s: still held, not cancelled', async (_n, answer) => {
    h.onDo.value = true;
    h.findMany.mockResolvedValue([heldOrder('o1')]);
    h.getPaymentStatus.mockResolvedValue(answer);
    const r = await h.handler!({ step });
    expect(h.updateStatus).not.toHaveBeenCalled();
    expect(r).toMatchObject({ held: 1, cancelled: 0 });
  });
});

// Every night the held orders are named, per store, until each is settled (not only a count in a platform line).
describe('order-auto-cancel-unpaid: the nightly held list', () => {
  it('one store-scoped alert per store, naming each held order', async () => {
    const held = (id: string, storeId: string) => ({
      ...gatewayOrder(id, { amountMismatch: true, paidAmount: 4000 }),
      storeId,
    });
    h.findMany.mockResolvedValue([held('o1', 's1'), held('o2', 's1'), held('o3', 's2')]);
    h.getPaymentStatus.mockResolvedValue({ status: 'failed' });
    await h.handler!({ step });
    const perStore = h.sendAlert.mock.calls
      .map(
        c =>
          c[0] as {
            scope?: string;
            store?: { id: string };
            source: string;
            context: { orders: Array<{ orderId: string }> };
          }
      )
      .filter(a => a.source === 'order.auto_cancel.held_payments');
    expect(perStore.map(a => [a.scope, a.store?.id])).toEqual([
      ['store', 's1'],
      ['store', 's2'],
    ]);
    expect(perStore[0]!.context.orders.map((o: { orderId: string }) => o.orderId)).toEqual([
      'o1',
      'o2',
    ]);
    expect(perStore[1]!.context.orders).toEqual([
      expect.objectContaining({ orderId: 'o3', orderNumber: 'o3', paymentId: 'p-o3' }),
    ]);
  });
});
