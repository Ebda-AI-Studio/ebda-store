import { describe, expect, it } from 'vitest';
import { PAY_REFUSAL_WORDS } from './pay-refusal';

describe('PAY_REFUSAL_WORDS', () => {
  it('a second tap says nothing about an earlier payment, so it is true for a cash order', () => {
    const [en, ar] = PAY_REFUSAL_WORDS.PAYMENT_IN_PROGRESS!;
    expect(en).not.toContain('payment');
    expect(ar).not.toContain('الدفع');
  });

  it('a payment that is not confirmed tells someone already charged what to do', () => {
    expect(PAY_REFUSAL_WORDS.PAYMENT_NOT_CONFIRMED![0]).toContain(
      'contact the store before you pay again'
    );
  });
});
