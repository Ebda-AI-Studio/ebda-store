import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// REFUND-LIKE-SHOPIFY-1221: the dialog sends REQUESTS (an amount in piastres, a delivery-fee choice) and the server clamps them; store
// credit is disabled with a reason for a guest; every control is 48 px; ar and en carry the same new keys.
const src = readFileSync(new URL('./PartialRefundButton.tsx', import.meta.url), 'utf8');
// the catalogue is read as plain JSON; its nested objects are checked key by key below
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Catalogue = Record<string, any>;
const messages = (lang: 'en' | 'ar'): Catalogue =>
  JSON.parse(
    readFileSync(new URL(`../../../../../../i18n/messages/${lang}.json`, import.meta.url), 'utf8')
  ).orders.detail.partialRefund;

describe('partial refund dialog: amount, delivery fee, store credit', () => {
  it('sends the typed amount in piastres only when the merchant typed one, and the delivery fee as a mode', () => {
    expect(src).toContain('...(amountText !== null ? { amount: typedMinor } : {})');
    expect(src).toContain("{ shipping: { mode: 'full' } }");
    expect(src).toContain("{ shipping: { mode: 'amount', amount: shipMinor } }");
    // money is read as integer piastres from a decimal string, never a float
    expect(src).toContain('readMinor(');
  });

  it('says it is the whole order, and shows its own sentence for each unfinished refund', () => {
    expect(src).toContain('...(wholeOrder ? { wholeOrder: true } : {})');
    for (const [flag, key] of [
      ['press_again', 'REFUND_PRESS_AGAIN'],
      ['check_timeline', 'REFUND_CHECK_TIMELINE'],
    ]) {
      expect(src).toContain(`${flag}: '${key}'`);
      for (const lang of ['en', 'ar'] as const) expect(messages(lang).errors[key]).toBeTruthy();
    }
  });

  it('disables store credit with a reason when the quote says it is not available (guest, wallet off)', () => {
    expect(src).toContain("disabled={m === 'store_credit' && !storeCreditOk}");
    expect(src).toContain('quote?.storeCreditAvailable === true');
    expect(src).toContain('data-testid="store-credit-unavailable"');
  });

  it('lets a lowered amount through but shows the cap and never submits above the refundable remaining', () => {
    expect(src).toContain('const finalMinor = Math.min(wantedMinor, capMinor);');
    expect(src).toContain('finalMinor > 0');
  });

  it('every control is at least 48 px tall', () => {
    expect(src).toContain("const TOUCH = 'min-h-12';");
    const withTouch = src.match(/\$\{TOUCH\}|className=\{TOUCH\}/g) ?? [];
    expect(withTouch.length).toBeGreaterThanOrEqual(4);
    // the buttons take the primitive's 48 px size (admin button system B2), not a className
    expect(src.match(/size="lg"/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('ar and en carry the same new keys, and the Arabic is a sentence, not the English', () => {
    const en = messages('en');
    const ar = messages('ar');
    const keys = [
      'amountLabel',
      'amountHint',
      'amountOverCap',
      'amountInvalid',
      'amountReset',
      'shippingLabel',
      'shippingNone',
      'shippingNoneCardAll',
      'shippingFull',
      'shippingCustom',
      'shippingAmountLabel',
      'shippingNoneLeft',
      'restockNote',
    ];
    for (const k of keys) {
      expect(typeof en[k], `en.${k}`).toBe('string');
      expect(typeof ar[k], `ar.${k}`).toBe('string');
      expect(ar[k]).not.toBe(en[k]);
    }
    for (const k of ['guest', 'wallet_off']) {
      expect(en.storeCreditUnavailable[k]).toBeTruthy();
      expect(ar.storeCreditUnavailable[k]).toBeTruthy();
    }
    for (const k of ['SHIPPING_EXCEEDS_PAID', 'GUEST_STORE_CREDIT', 'STORE_CREDIT_OFF']) {
      expect(en.errors[k]).toBeTruthy();
      expect(ar.errors[k]).toBeTruthy();
    }
    expect(en.methods.store_credit).toBeTruthy();
    expect(ar.methods.store_credit).toBeTruthy();
    // placeholders match between languages
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of keys) expect(ph(ar[k]), k).toBe(ph(en[k]));
  });
});
