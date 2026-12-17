/** INSTAPAY-HOLD-REASON-1216: listStoreClaims never tells a merchant a held amount for an add-on receipt or a non-positive quote. */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  claims: [] as Array<Record<string, unknown>>,
  autos: [] as Array<Record<string, unknown>>,
}));
vi.mock('@ebda/database', async importOriginal => {
  const real = await importOriginal<typeof import('@ebda/database')>();
  const tx = {
    manualPaymentClaim: { findMany: async () => h.claims },
    instapayReceipt: { findMany: async () => [] },
    instapayAutoConfirmation: { findMany: async () => h.autos },
  };
  return { ...real, withStore: (_id: string, fn: (t: unknown) => unknown) => fn(tx) };
});

import { listStoreClaims } from '@api/services/billing/account.service';

const claim = (id: string, planCode: string) => ({
  id,
  planCode,
  billingInterval: 'monthly',
  amountMinor: 49_900,
  method: 'instapay',
  paymentReference: `EBD-${id}`,
  payerReference: null,
  status: 'pending',
  reviewNote: null,
  createdAt: new Date(),
  reviewedAt: null,
});
const auto = (claimId: string, expectedAmountMinor: number) => ({
  claimId,
  state: 'needs_human',
  graceUntil: null,
  reasons: ['AMOUNT_MISMATCH'],
  amountMinor: 40_000,
  expectedAmountMinor,
});

describe('listStoreClaims heldAmount', () => {
  it('a plan claim held for its amount shows both numbers; an add-on claim and a zero quote show none', async () => {
    h.claims = [claim('plan', 'growth'), claim('addon', 'addon:ai-pack'), claim('zero', 'growth')];
    h.autos = [auto('plan', 49_900), auto('addon', 49_900), auto('zero', 0)];
    const out = await listStoreClaims('s1');
    const held = (id: string) => out.find(c => c.id === id)?.autoConfirm?.heldAmount;
    expect(held('plan')).toEqual({ receiptMinor: 40_000, expectedMinor: 49_900 });
    expect(held('addon')).toBeNull();
    expect(held('zero')).toBeNull();
  });
});
