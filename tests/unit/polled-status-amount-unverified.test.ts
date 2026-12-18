/**
 * #625: a status poll whose answer stated no amount tells the DO so (`amountUnverified`), and one that stated it does not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  paymentWebhook: vi.fn(async () => ({
    outcome: 'replayed',
    paymentId: 'p1',
    orderId: 'o1',
    paymentStatus: 'completed',
    orderStatus: 'confirmed',
    alerts: [],
    postCommit: [],
  })),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeMoney: async () => ({ paymentWebhook: h.paymentWebhook }),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => undefined) }));

const { PaymentService } = await import('@api/services/payment-providers/payment.factory');

const pay = { provider: 'kashier', transactionId: 'tx-1', amount: 85000, currency: 'EGP' };

describe('applyPolledStatusOnDo amountUnverified (#625)', () => {
  beforeEach(() => h.paymentWebhook.mockClear());

  it('no paidAmount in the answer: confirms at the payment amount, flagged unverified', async () => {
    await PaymentService.applyPolledStatusOnDo('s1', pay, 'completed', {});
    const input = (h.paymentWebhook.mock.calls[0] as any)[0].input;
    expect(input).toMatchObject({ amount: 85000, amountUnverified: true });
  });

  it('money that arrived short raises a P0 (as a refresh did on main), a status note stays P1; who pressed Refresh rides along', async () => {
    const { sendAlert } = await import('@api/services/alerts.service');
    vi.mocked(sendAlert).mockClear();
    h.paymentWebhook.mockResolvedValueOnce({
      outcome: 'held',
      paymentId: 'p1',
      orderId: 'o1',
      paymentStatus: 'pending',
      orderStatus: 'pending',
      alerts: [
        { kind: 'amount_mismatch', paymentId: 'p1', orderId: 'o1', body: 'short' },
        { kind: 'amount_unverified', paymentId: 'p1', orderId: 'o1', body: 'note' },
      ],
      postCommit: [],
    } as any);
    await PaymentService.applyPolledStatusOnDo(
      's1',
      pay,
      'completed',
      { paidAmount: 100, paidCurrency: 'EGP' },
      'admin_refresh',
      'staff-9'
    );
    const levels = vi
      .mocked(sendAlert)
      .mock.calls.map(c => [(c[0] as any).source, (c[0] as any).level]);
    expect(levels).toEqual([
      ['payment.webhook.amount_mismatch', 'p0'],
      ['payment.webhook.amount_unverified', 'p1'],
    ]);
    expect((h.paymentWebhook.mock.calls.at(-1) as any)[0].input.triggeredByUserId).toBe('staff-9');
  });

  it('a stated paidAmount is passed as the gateway said it, not flagged', async () => {
    await PaymentService.applyPolledStatusOnDo('s1', pay, 'completed', {
      paidAmount: 40000,
      paidCurrency: 'EGP',
    });
    const input = (h.paymentWebhook.mock.calls[0] as any)[0].input;
    expect(input).toMatchObject({ amount: 40000, amountUnverified: false });
  });

  it("a stated amount with NO stated currency is flagged too: our own currency is a fallback, not the gateway's word", async () => {
    await PaymentService.applyPolledStatusOnDo('s1', pay, 'completed', { paidAmount: 40000 });
    const input = (h.paymentWebhook.mock.calls[0] as any)[0].input;
    expect(input).toMatchObject({ amountUnverified: true });
  });
});

// Every alert a Durable Object payment section raises gets its own throttle bucket per ORDER: within the 5-minute throttle a
// declined-attempt alert for order A must not swallow order B's real short-capture alert in the same store. A failed answer on a
// held payment has its own kind, and a status poll raises it at P1 like the webhook path (money that arrived short stays P0).
describe('Durable Object payment alerts: one throttle bucket per order', () => {
  type Sent = { level: string; source: string; title: string; throttleBy?: string };
  const sent = async () => {
    const { sendAlert } = await import('@api/services/alerts.service');
    return vi.mocked(sendAlert).mock.calls.map(c => c[0] as Sent);
  };
  const result = (alerts: Array<{ kind: string; orderId: string }>) =>
    ({
      outcome: 'held',
      paymentId: 'p1',
      orderId: 'o1',
      paymentStatus: 'pending',
      orderStatus: 'pending',
      alerts: alerts.map(a => ({ ...a, paymentId: `p-${a.orderId}`, body: a.kind })),
      postCommit: [],
    }) as any;

  beforeEach(async () => {
    const { sendAlert } = await import('@api/services/alerts.service');
    vi.mocked(sendAlert).mockClear();
  });

  it('a status poll: the failed answer on a held payment is P1, a short capture P0, each keyed by its order', async () => {
    h.paymentWebhook.mockResolvedValueOnce(
      result([
        { kind: 'failed_answer_on_held_payment', orderId: 'oA' },
        { kind: 'amount_mismatch', orderId: 'oB' },
      ])
    );
    await PaymentService.applyPolledStatusOnDo('s1', pay, 'failed', {});
    expect(await sent()).toEqual([
      expect.objectContaining({
        level: 'p1',
        source: 'payment.webhook.failed_answer_on_held_payment',
        throttleBy: 'oA',
      }),
      expect.objectContaining({
        level: 'p0',
        source: 'payment.webhook.amount_mismatch',
        throttleBy: 'oB',
      }),
    ]);
  });

  it('a delivered webhook: P1 per alert, each keyed by its order', async () => {
    PaymentService.sendDoPaymentAlerts('s1', 'kashier webhook', [
      { kind: 'failed_answer_on_held_payment', orderId: 'oA', paymentId: 'pA', body: 'declined' },
      { kind: 'amount_mismatch', orderId: 'oB', paymentId: 'pB', body: 'short' },
    ]);
    const out = await sent();
    expect(out.map(a => [a.level, a.title, a.throttleBy])).toEqual([
      ['p1', 'kashier webhook: failed_answer_on_held_payment', 'oA'],
      ['p1', 'kashier webhook: amount_mismatch', 'oB'],
    ]);
  });

  it('a refund poll: keyed by its order too', async () => {
    h.paymentWebhook.mockResolvedValueOnce(
      result([{ kind: 'refund_exceeds_charge', orderId: 'oC' }])
    );
    await PaymentService.applyPolledRefundOnDo(
      's1',
      { provider: 'kashier', transactionId: 'tx-1' },
      { refundId: 'r1', status: 'completed', amount: 100 }
    );
    expect(await sent()).toEqual([
      expect.objectContaining({
        level: 'p1',
        throttleBy: 'oC',
        title: 'kashier refund poll: refund_exceeds_charge',
      }),
    ]);
  });
});
