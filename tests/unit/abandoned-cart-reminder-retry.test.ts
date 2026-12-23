/**
 * Register 3997: a cart reminder step was stamped as sent even when delivery failed. The dispatcher never throws, so it
 * now says what happened. The step is stamped before the send (so it cannot go out twice) and the stamp is taken back
 * when every channel that was tried failed; a step where any channel accepted is never run again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  dispatch: vi.fn(),
  updateMany: vi.fn(async (_a: unknown) => ({ count: 1 })),
  event: vi.fn(async () => undefined),
}));

vi.mock('@ebda/database', () => ({
  prisma: { abandonedCart: { updateMany: h.updateMany } },
  Prisma: { raw: (sql: string) => ({ sql }) },
  withRlsBypass: vi.fn(),
}));
vi.mock('@api/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: h.dispatch },
}));
vi.mock('@api/lib/inngest/send-after-commit', () => ({ sendEventAfterCommit: h.event }));
vi.mock('@api/services/redis.service', () => ({ redis: {} }));
vi.mock('@api/services/bundle.service', () => ({ resolveBundle: vi.fn() }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/config', () => ({
  config: { webUrl: 'https://ebda.app', encryptionKey: 'k'.repeat(32) },
}));

import { abandonedCartService } from '@api/services/abandoned-cart.service';

const HOUR = 60 * 60 * 1000;

const row = (ageMs = HOUR) => ({
  id: 'ac-1',
  storeId: 'store-1',
  status: 'pending',
  nextStepAt: new Date(Date.now() - 1000),
  createdAt: new Date(Date.now() - ageMs),
  cartTotal: 5000,
  cartItemCount: 2,
  customer: null,
  store: { domain: 'shop.example', slug: 'shop', name: 'Shop' },
});

type Write = { where: Record<string, unknown>; data: Record<string, unknown> };
/** every write of the step, in order: the claim first, then what takes part of it back */
const writes = () => h.updateMany.mock.calls.map(c => c[0] as Write);

describe('abandoned-cart reminder: a failed send', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.updateMany.mockResolvedValue({ count: 1 });
    vi.spyOn(abandonedCartService, 'getConfig').mockResolvedValue({
      step1Enabled: true,
      step1DelayMinutes: 60,
      step2Enabled: true,
      step2DelayMinutes: 240,
      step3Enabled: false,
      step3DelayMinutes: 1440,
      autoCouponEnabled: false,
    } as never);
  });

  it('is stamped before the send, so a sweep that dies cannot send it twice', async () => {
    let atSend: Write[] = [];
    h.dispatch.mockImplementation(async () => {
      atSend = writes();
      return { accepted: 1, failed: 0 };
    });
    await abandonedCartService.sendStep(row(), 1);

    expect(atSend[0]?.data).toMatchObject({ status: 'step1_sent', step1SentAt: expect.any(Date) });
    // the claim takes only the row as the sweep saw it, and only while it is due
    expect(atSend[0]?.where).toEqual({
      id: 'ac-1',
      storeId: 'store-1',
      status: 'pending',
      nextStepAt: { lte: expect.any(Date) },
    });
  });

  it('the last step is not expired until it has gone out, so an order placed meanwhile still recovers the cart', async () => {
    let atSend: Write[] = [];
    h.dispatch.mockImplementation(async () => {
      atSend = writes();
      return { accepted: 1, failed: 0 };
    });
    await abandonedCartService.sendStep({ ...row(), status: 'step1_sent' }, 2);

    expect(atSend[0]?.data).toMatchObject({ status: 'step2_sent', nextStepAt: null });
    expect(writes()[1]).toEqual({
      where: { id: 'ac-1', storeId: 'store-1', status: 'step2_sent' },
      data: { status: 'expired' },
    });
  });

  it('every channel failed: the stamp is taken back and the step is due again later', async () => {
    h.dispatch.mockResolvedValue({ accepted: 0, failed: 1 });
    await abandonedCartService.sendStep(row(), 1);

    expect(writes()[1]?.data).toMatchObject({ status: 'pending', step1SentAt: null });
    expect((writes()[1]!.data.nextStepAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(h.event).not.toHaveBeenCalled();
  });

  it('one channel accepted: the step stands, even if another failed (never sent twice)', async () => {
    h.dispatch.mockResolvedValue({ accepted: 1, failed: 1 });
    await abandonedCartService.sendStep(row(), 1);

    expect(writes()).toHaveLength(1);
    expect(h.event).toHaveBeenCalledTimes(1);
  });

  it('nothing to send on: the sequence moves on without a sent time', async () => {
    h.dispatch.mockResolvedValue({ accepted: 0, failed: 0 });
    await abandonedCartService.sendStep(row(), 1);

    expect(writes()[1]?.data).toEqual({ step1SentAt: null });
    expect(h.event).not.toHaveBeenCalled();
  });

  it('gives up after a day of failures, without a sent time', async () => {
    h.dispatch.mockResolvedValue({ accepted: 0, failed: 1 });
    await abandonedCartService.sendStep(row(26 * HOUR), 1);

    expect(writes()[1]?.data).toEqual({ step1SentAt: null });
  });

  it('two sweeps on one row: the one that loses the claim sends nothing', async () => {
    h.updateMany.mockResolvedValue({ count: 0 });
    await abandonedCartService.sendStep(row(), 1);

    expect(h.dispatch).not.toHaveBeenCalled();
    expect(h.updateMany).toHaveBeenCalledTimes(1);
  });
});
