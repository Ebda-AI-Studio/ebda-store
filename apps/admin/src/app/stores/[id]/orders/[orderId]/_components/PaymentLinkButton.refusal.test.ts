import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import ar from '@/i18n/messages/ar.json';
import en from '@/i18n/messages/en.json';

// PAY-CHECK-BEFORE-RETRY-1222: the API's refusal is written for a shopper; the merchant gets their own words.
describe('PaymentLinkButton when the earlier payment is not confirmed', () => {
  const src = readFileSync(join(__dirname, 'PaymentLinkButton.tsx'), 'utf8');

  it('shows its own sentence, and says when the link is the one already there', () => {
    expect(src).toMatch(/'PAYMENT_NOT_CONFIRMED'\s+\? t\('notConfirmed'\)/);
    expect(src).toMatch(/result\.reused \? t\('sameLink'\) : t\('successGenerated'\)/);
  });

  it.each([en, ar])('both languages have the words', catalog => {
    const words = catalog.orders.paymentLinkButton;
    expect(words.notConfirmed).toBeTruthy();
    expect(words.sameLink).toBeTruthy();
  });
});
