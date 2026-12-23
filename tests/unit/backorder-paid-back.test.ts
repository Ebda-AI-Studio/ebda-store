/**
 * REFUND-FIXES-1222: "I paid this back" records in the DO first, then asks for the credit note and the books entry. A press that
 * fails between the two must be finished by the next press, with the figure on the record, not the one typed the second time.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const backorderPaidBack = vi.fn();
const applyRefundEffects = vi.fn();
vi.mock('@ebda/database', () => ({
  prisma: { return: {}, order: {}, orderItem: {}, returnItem: {}, orderEvent: {}, payment: {} },
  Prisma: {},
  ReturnStatus: {},
  ReturnType: {},
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeMoney: vi
    .fn()
    .mockResolvedValue({ backorderPaidBack: (...a: unknown[]) => backorderPaidBack(...a) }),
  storeDb: vi.fn(),
}));
vi.mock('@api/services/payment-providers/payment.factory', () => ({
  PaymentService: {},
  findOutstandingRefundClaims: vi.fn(),
  reconcileOutstandingRefundClaims: vi.fn(),
}));
vi.mock('@api/services/order.service', () => ({
  OrderService: { applyRefundEffects: (...a: unknown[]) => applyRefundEffects(...a) },
}));
vi.mock('@api/services/feature.service', () => ({ featureService: { isFeatureEnabled: vi.fn() } }));
vi.mock('@api/services/email.service', () => ({ EmailService: {} }));
vi.mock('@api/services/socket.service', () => ({ socketService: { emitToStore: vi.fn() } }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { ReturnService } from '@api/services/return.service';

const DATA = {
  orderId: 'o1',
  lineId: 'b1',
  amount: 2000,
  method: 'cash' as const,
  reference: null,
};

describe('ReturnService.backorderPaidBack', () => {
  beforeEach(() => {
    backorderPaidBack.mockReset();
    applyRefundEffects.mockReset();
  });

  it('a first press that fails after the booking is finished once by the second, with the recorded amount', async () => {
    backorderPaidBack.mockResolvedValueOnce({
      amount: 2000,
      alreadyRecorded: false,
      refundKey: 'refund:payback:b1',
    });
    backorderPaidBack.mockResolvedValueOnce({
      amount: 2000,
      alreadyRecorded: true,
      refundKey: 'refund:payback:b1',
    });
    applyRefundEffects.mockRejectedValueOnce(new Error('enqueue failed'));

    await expect(ReturnService.backorderPaidBack('s1', DATA)).rejects.toMatchObject({
      statusCode: 502,
    });
    const second = await ReturnService.backorderPaidBack('s1', { ...DATA, amount: 500 });

    expect(second).toMatchObject({ amount: 2000, alreadyRecorded: true });
    expect(applyRefundEffects).toHaveBeenLastCalledWith(
      's1',
      'o1',
      expect.objectContaining({
        partial: expect.objectContaining({ refundKey: 'refund:payback:b1', refundAmount: 2000 }),
      })
    );
    expect(applyRefundEffects).toHaveBeenCalledTimes(2);
  });
});
