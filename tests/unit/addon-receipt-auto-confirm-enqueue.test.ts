/**
 * INSTAPAY-AUTO-1: an add-on receipt goes through the automatic check exactly like a plan receipt. Skipping it would drop the receipt
 * from the global duplicate index shared with Chat and remove the needs_human row that drives the waiting notice and the digest reminder.
 * Mutation: skip enqueueAutoConfirm for `addon:` claims in submitSubscriptionReceipt -> the call count below is 0.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORE = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
  enqueue: vi.fn(async () => 'queued'),
  submit: vi.fn(async () => ({ id: 'r1', status: 'submitted' })),
}));

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  prisma: {},
  withStore: async (_id: string, fn: (t: unknown) => unknown) =>
    fn({
      store: { findUnique: async () => ({ ownerId: null, billingSuspendedReason: null }) },
      storeSubscription: {
        findUnique: async () => ({
          id: 'sub1',
          status: 'active',
          planCode: 'growth',
          pendingPlanCode: null,
          currentPeriodStart: null,
          currentPeriodEnd: null,
          paymentReference: 'EBD-TESTREF1',
        }),
      },
      manualPaymentClaim: {
        count: async () => 0,
        create: async ({ data }: { data: Record<string, unknown> }) => ({ id: 'claim1', ...data }),
      },
      billingEvent: { findFirst: async () => null },
      instapayReceipt: {
        update: async () => ({
          id: 'r1',
          kind: 'subscription',
          status: 'submitted',
          flags: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
    }),
  acrossStores: vi.fn(),
  currentStoreId: () => null,
}));
vi.mock('@api/services/billing/manual-config', () => ({
  instapayHandle: () => 'ebda@instapay',
  instapayMobile: () => null,
  instapayPayees: () => [],
  instapayQrUrl: () => null,
}));
vi.mock('@api/services/payment-providers/instapay-receipt.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  InstapayReceiptService: { submit: h.submit },
}));
vi.mock('@api/services/billing/instapay-auto-confirm.service', () => ({
  enqueueAutoConfirm: h.enqueue,
  releaseDedupeAfterReject: vi.fn(),
  releaseDedupeAfterVoid: vi.fn(),
}));

import { submitSubscriptionReceipt } from '@api/services/billing/account.service';

const fields = { reference: '123456789012' } as never;

beforeEach(() => {
  h.enqueue.mockClear();
  h.submit.mockClear();
});

describe('add-on receipt: the automatic check still runs', () => {
  it('an add-on submit enqueues the auto-confirm decision for its claim', async () => {
    await submitSubscriptionReceipt({
      storeId: STORE,
      receiptId: 'r1',
      fields,
      addon: { planCode: 'addon:feature:product-faq', amountMinor: 5000 },
    });
    expect(h.enqueue).toHaveBeenCalledTimes(1);
    expect(h.enqueue).toHaveBeenCalledWith(STORE, 'claim1');
  });
});
