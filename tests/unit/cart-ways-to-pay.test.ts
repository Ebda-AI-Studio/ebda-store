// Finding 45: the cart (and the Dahab bag) name only the ways to pay THIS cart can use, by the rule checkout uses.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deriveAcceptedPaymentBadges } from '../../apps/web/src/lib/accepted-payment-badges';
import {
  cartHasGoldLine,
  goldPrepaidOnlyFrom,
  paymentOptionOffered,
} from '../../apps/web/src/lib/gold-display';

const ROOT = path.resolve(__dirname, '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

const config = {
  methods: {
    paymob: [{ code: 'card' }, { code: 'valu' }, { code: 'wallet' }],
    fawry: [{ code: 'payatfawry' }],
  },
  cod: { displayName: 'Cash on Delivery', displayNameAr: 'الدفع عند الاستلام' },
  instapay: { displayName: 'InstaPay', displayNameAr: 'إنستاباي' },
};

describe('ways to pay for this cart', () => {
  it('a cart without gold names every way the store enables', () => {
    expect(deriveAcceptedPaymentBadges(config).map(b => b.code)).toEqual([
      'card',
      'valu',
      'wallet',
      'payatfawry',
      'cod',
      'instapay',
    ]);
    expect(deriveAcceptedPaymentBadges(config, { hasGold: false })).toEqual(
      deriveAcceptedPaymentBadges(config)
    );
  });

  it('a cart with a gold piece names only what checkout offers: no cash on delivery, no installments, no pay at Fawry', () => {
    expect(deriveAcceptedPaymentBadges(config, { hasGold: true }).map(b => b.code)).toEqual([
      'card',
      'wallet',
      'instapay',
    ]);
  });

  it('a gold cart on a store that is cash on delivery only names no way', () => {
    expect(
      deriveAcceptedPaymentBadges({ methods: {}, cod: config.cod }, { hasGold: true })
    ).toEqual([]);
  });

  it('when the merchant allows deferred payment for gold, they are named again', () => {
    expect(
      deriveAcceptedPaymentBadges({ ...config, goldPrepaidOnly: false }, { hasGold: true }).map(
        b => b.code
      )
    ).toContain('cod');
  });

  it('an unknown flag means gold is prepaid only (as in checkout)', () => {
    expect(goldPrepaidOnlyFrom(undefined)).toBe(true);
    expect(goldPrepaidOnlyFrom(false)).toBe(false);
  });

  it('the rule is one function: offered ids, gold lines', () => {
    const gold = { hasGold: true, goldPrepaidOnly: true };
    expect(paymentOptionOffered('cod', gold)).toBe(false);
    expect(paymentOptionOffered('instapay', gold)).toBe(true);
    expect(paymentOptionOffered('paymob:valu', gold)).toBe(false);
    expect(paymentOptionOffered('cod', { hasGold: false, goldPrepaidOnly: true })).toBe(true);
    expect(cartHasGoldLine([{ gold: { karat: 21 } }])).toBe(true);
    expect(cartHasGoldLine([{ gold: { karat: 21 }, unavailable: true }, {}])).toBe(false);
  });

  it('checkout, the cart row and the Dahab bag all use the shared rule, with no copy', () => {
    expect(src('apps/web/src/app/checkout/CheckoutClient.tsx')).toContain('paymentOptionOffered(');
    expect(src('apps/web/src/lib/accepted-payment-badges.ts')).toContain('paymentOptionOffered(');
    expect(src('apps/web/src/templates/dahab/CartDrawer.tsx')).toContain('useCartPaymentBadges');
    expect(src('apps/web/src/components/AcceptedPaymentBadges.tsx')).toContain(
      'useCartPaymentBadges'
    );
    // the bag no longer says the same three ways for every shop
    expect(src('apps/web/src/templates/dahab/CartDrawer.tsx')).not.toMatch(/InstaPay, cards/);
  });
});
