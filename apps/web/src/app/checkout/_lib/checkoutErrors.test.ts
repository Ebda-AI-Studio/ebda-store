import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkoutConflict,
  orderLocale,
  orderOutcomeUnknown,
  personalisationRequiredCopy,
  subscriptionRequiredCopy,
  variantRequiredCopy,
} from './checkoutErrors';

const en = (e: string) => e;
const ar = (_e: string, a: string) => a;

describe('subscriptionRequiredCopy', () => {
  it('maps SUBSCRIPTION_REQUIRED to the shopper message in both languages', () => {
    expect(subscriptionRequiredCopy('SUBSCRIPTION_REQUIRED', en)).toBe(
      'This store is not taking orders right now. Please try again later.'
    );
    expect(subscriptionRequiredCopy('SUBSCRIPTION_REQUIRED', ar)).toBe(
      'المتجر مش بيستقبل طلبات دلوقتي. جرّب تاني بعدين.'
    );
  });
  it('ignores other codes', () => {
    expect(subscriptionRequiredCopy('PAYMENT_FAILED', en)).toBeNull();
  });
});

const tAr = (_en: string, ar: string) => ar;
const tEn = (en: string) => en;

describe('personalisationRequiredCopy', () => {
  const details = {
    productIds: ['p1'],
    products: [
      {
        productId: 'p1',
        name: 'Linen Abaya',
        nameAr: 'عباية كتان',
        label: '',
        labelAr: 'الاسم للتطريز',
      },
    ],
  };

  it('ignores other codes', () => {
    expect(personalisationRequiredCopy('EMPTY_CART', details, tAr, 'ar')).toBeNull();
  });

  it('names the field and the item, Arabic first', () => {
    expect(personalisationRequiredCopy('PERSONALISATION_REQUIRED', details, tAr, 'ar')).toBe(
      'اكتب الاسم للتطريز لـ عباية كتان من صفحة المنتج.'
    );
  });

  it('an Arabic-only label reads as the platform default in English, never Arabic or blank (F4)', () => {
    expect(personalisationRequiredCopy('PERSONALISATION_REQUIRED', details, tEn, 'en')).toBe(
      'Add “your personalisation” for Linen Abaya on its product page.'
    );
  });

  it('still explains itself without details', () => {
    expect(personalisationRequiredCopy('PERSONALISATION_REQUIRED', undefined, tAr, 'ar')).toBe(
      'في منتج في سلتك محتاج تخصيص. اكتبه من صفحة المنتج.'
    );
  });

  it('a piece of a box says to remove the box: a box has no field for the text', () => {
    const boxed = { products: [{ ...details.products[0], inBox: true }] };
    expect(personalisationRequiredCopy('PERSONALISATION_REQUIRED', boxed, tEn, 'en')).toBe(
      'The personalisation for Linen Abaya cannot be added inside a bundle. Remove the bundle and order the item on its own.'
    );
  });
});

describe('variantRequiredCopy (FU46 M-6)', () => {
  const tEn = (en: string) => en;
  const tAr = (_en: string, ar: string) => ar;
  const details = { products: [{ name: 'Linen Abaya', nameAr: 'عباية كتان' }, { name: 'Scarf' }] };
  it('names the items, in the shopper language, falling back across languages', () => {
    expect(variantRequiredCopy('VARIANT_REQUIRED', details, tEn, 'en')).toBe(
      'Please choose a size for Linen Abaya, Scarf on its product page.'
    );
    expect(variantRequiredCopy('VARIANT_REQUIRED', details, tAr, 'ar')).toBe(
      'اختار المقاس لـ عباية كتان، Scarf من صفحة المنتج.'
    );
  });
  it('still explains itself without details, and ignores other codes', () => {
    expect(variantRequiredCopy('VARIANT_REQUIRED', undefined, tAr, 'ar')).toContain('المقاس');
    expect(variantRequiredCopy('EMPTY_CART', details, tEn, 'en')).toBeNull();
  });
});

describe('checkout order payload locale', () => {
  it('maps the storefront language to the order locale', () => {
    expect(orderLocale('ar')).toBe('ar');
    expect(orderLocale('en')).toBe('en');
    expect(orderLocale('fr')).toBe('en');
  });

  it('CheckoutClient sends it on api.createOrder (Arabic variant snapshot + email language)', () => {
    const src = readFileSync(join(__dirname, '..', 'CheckoutClient.tsx'), 'utf8');
    const call = src.slice(src.indexOf('await sendOrder({'));
    const body = call.slice(0, call.indexOf('const finishFirstOrder'));
    expect(body).toContain('locale: orderLocale(language)');
    expect(src).toContain('api.createOrder(attempt.order');
  });
});

describe('a checkout that already made an order (IDEMPOTENCY_CONFLICT)', () => {
  const claimed = { reason: 'changed', orderNumber: '1001', cartClaimed: true };

  it('names the first order, says the changes were not applied, and offers to finish it while its details are known', () => {
    const known = checkoutConflict(claimed, true, en)!;
    expect(known).toMatchObject({ canFinish: true, cartClaimed: true });
    expect(known.message).toContain('1001');
    expect(known.message).toContain('not applied');
    const lost = checkoutConflict(claimed, false, en)!;
    expect(lost.canFinish).toBe(false);
    expect(lost.message).not.toContain('Finish');
    expect(known.messageWithoutFinish).toBe(lost.message);
    expect(checkoutConflict(claimed, true, ar)!.message).toContain('1001');
  });

  it('a cart that was filled again may be ordered, as a second order', () => {
    const again = checkoutConflict({ ...claimed, cartClaimed: false }, true, en)!;
    expect(again).toMatchObject({ canFinish: false, cartClaimed: false });
    expect(again.message).toContain('second, separate order');
  });

  it('another customer is told nothing about the order; an answer without a reason is left to the caller', () => {
    const other = checkoutConflict({ reason: 'other-customer', orderNumber: '1001' }, true, en)!;
    expect(other.message).not.toContain('1001');
    expect(other.canFinish).toBe(false);
    expect(checkoutConflict(undefined, true, en)).toBeNull();
  });

  it('only a missing answer leaves the outcome open', () => {
    expect(orderOutcomeUnknown('TIMEOUT')).toBe(true);
    expect(orderOutcomeUnknown('NETWORK_ERROR')).toBe(true);
    expect(orderOutcomeUnknown('INVALID_COUPON')).toBe(false);
    expect(orderOutcomeUnknown(undefined)).toBe(false);
  });
});
