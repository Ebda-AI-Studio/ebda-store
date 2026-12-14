import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Register «Shopper messages in Egyptian Arabic»: the two MSA checkout labels stay Egyptian. */
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('checkout labels are Egyptian, not MSA', () => {
  const files = [
    'apps/web/src/app/checkout/OrderSummary.tsx',
    'apps/web/src/app/checkout/CheckoutClient.tsx',
    'apps/web/src/contexts/LanguageContext.tsx',
  ];
  for (const f of files) {
    it(`${f} has no «اختر المنطقة» / «المتابعة للدفع»`, () => {
      const src = read(f);
      expect(src).not.toContain('اختر المنطقة');
      expect(src).not.toContain('المتابعة للدفع');
    });
  }
  it('the replacements are in place', () => {
    expect(read('apps/web/src/app/checkout/OrderSummary.tsx')).toContain('اختار المنطقة');
    expect(read('apps/web/src/app/checkout/CheckoutClient.tsx')).toContain('كمّل للدفع');
  });
});
