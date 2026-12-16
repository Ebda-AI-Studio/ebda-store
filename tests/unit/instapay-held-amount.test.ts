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
  it('an unreadable receipt amount claims no mismatch', () => {
    expect(heldAmountOf(row({ amountMinor: null }))).toBeNull();
  });
  it('a receipt equal to the quote claims no mismatch (the hold came from a price/VAT change after submit)', () => {
    expect(heldAmountOf(row({ amountMinor: 49_900 }))).toBeNull();
  });
  it('an add-on claim or a non-positive expected amount shows nothing', () => {
    expect(heldAmountOf(row({ planCode: 'addon:ai-pack' }))).toBeNull();
    expect(heldAmountOf(row({ expectedAmountMinor: 0 }))).toBeNull();
    expect(heldAmountOf(row({ expectedAmountMinor: -1 }))).toBeNull();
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
