/** INSTAPAY-HOLD-REASON-1216: the merchant is told the receipt's amount and the plan price only when the hold is about the amount. */
import { describe, expect, it } from 'vitest';
import { heldAmountOf } from '@api/services/billing/account.service';

const row = (over: Partial<Parameters<typeof heldAmountOf>[0]>) => ({
  state: 'needs_human',
  reasons: ['AMOUNT_MISMATCH'],
  amountMinor: 40_000,
  expectedAmountMinor: 49_900,
  ...over,
});

describe('heldAmountOf', () => {
  it('an amount hold shows both numbers', () => {
    expect(heldAmountOf(row({}))).toEqual({ receiptMinor: 40_000, expectedMinor: 49_900 });
  });
  it('an unreadable receipt amount is null (the UI then shows no number line)', () => {
    expect(heldAmountOf(row({ amountMinor: null }))).toEqual({
      receiptMinor: null,
      expectedMinor: 49_900,
    });
  });
  it.each([
    ['another hold reason', { reasons: ['WRONG_HANDLE', 'LOOKS_EDITED'] }],
    ['a confirmed payment', { state: 'auto_confirmed' }],
    ['a reverted payment', { state: 'reverted' }],
    ['a payment still being decided', { state: 'pending_decision' }],
  ])('%s shows nothing', (_l, over) => {
    expect(heldAmountOf(row(over))).toBeNull();
  });
});
