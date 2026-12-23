import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// PAY-CHECK-BEFORE-RETRY-1222: the API's refusal is written for a shopper; the merchant gets their own words.
describe('PaymentLinkButton when the earlier payment is not confirmed', () => {
  const src = readFileSync(join(__dirname, 'PaymentLinkButton.tsx'), 'utf8');

  it('shows its own sentence, and says when the link is the one already there', () => {
    expect(src).toMatch(/'PAYMENT_NOT_CONFIRMED'\s+\? ta\.linkNotConfirmed/);
    expect(src).toMatch(/result\.reused \? ta\.sameLink : ta\.linkGenerated/);
  });
});
