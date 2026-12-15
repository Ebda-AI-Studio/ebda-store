/**
 * Add-ons rescue (store#1146 on main): the InstaPay receipt path of an ADD-ON refuses a second submit while one claim for the SAME
 * add-on waits (409 ADDON_AWAITING_CONFIRMATION): a duplicate is not another purchase. This is the one real consumer of that check;
 * addon-instapay.test.ts mocks account.service, so without this file the guard had no test (mutation: `if (open > 0)` -> never).
 * Money is never touched here: the refusal happens before any receipt, claim or ledger write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORE = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
  open: 0,
  counts: [] as any[],
  submit: vi.fn(),
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  withStore: async (_id: string, fn: (t: unknown) => unknown) =>
    fn({
      // assertPayableStore: a platform-operated store (no owner) is payable on its own
      store: { findUnique: async () => ({ ownerId: null, billingSuspendedReason: null }) },
      storeSubscription: {
        findUnique: async () => ({ paymentReference: 'EBD-TESTREF1' }),
      },
      manualPaymentClaim: {
        count: async (a: any) => {
          h.counts.push(a);
          return h.open;
        },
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
vi.mock('@api/services/payment-providers/instapay-receipt.service', () => ({
  InstapayReceiptService: { submit: h.submit },
}));

import { submitSubscriptionReceipt } from '@api/services/billing/account.service';

const fields = { reference: '123456789012' } as any;
const addon = { planCode: 'addon:feature:product-faq', amountMinor: 5000 };

beforeEach(() => {
  h.open = 0;
  h.counts = [];
  h.submit.mockReset();
});

describe('add-on receipt: one open claim per add-on', () => {
  it('a second submit while a claim for the SAME add-on waits is refused 409, before any receipt is created', async () => {
    h.open = 1;
    await expect(
      submitSubscriptionReceipt({ storeId: STORE, receiptId: 'r1', fields, addon })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ADDON_AWAITING_CONFIRMATION' });
    expect(h.submit).not.toHaveBeenCalled();
  });

  it('the open-claim read is scoped to this store, pending status and THIS add-on code', async () => {
    h.open = 1;
    await submitSubscriptionReceipt({ storeId: STORE, receiptId: 'r1', fields, addon }).catch(
      () => undefined
    );
    expect(h.counts[0]).toEqual({
      where: { storeId: STORE, status: 'pending', planCode: addon.planCode },
    });
  });
});
