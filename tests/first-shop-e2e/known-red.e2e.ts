import { expect, test } from '@playwright/test';
import { redUntilFixed } from './known-red';

// Made-up pages: a mark accepts its own fault and nothing else. Goes away together with the last mark.
const product = (price: string) => `<main><h1>شنطة قماش</h1>${price}</main>`;
const cart = (price: string) => `<main><dl><dt>الشحن</dt><dd>${price}</dd></dl></main>`;
const PAGES = {
  'delivery-price-on-product': {
    fault: product(''),
    wrongPrice: product('<div data-testid="delivery-price">التوصيل 99 ج.م</div>'),
  },
  'delivery-price-in-cart': {
    fault: cart('بيتحسب عند الدفع'),
    wrongPrice: cart('99 ج.م'),
  },
} as const;

for (const key of Object.keys(PAGES) as Array<keyof typeof PAGES>)
  test(`the known-red mark ${key} accepts only a missing price`, async ({ page }) => {
    const failed = () => Promise.reject(new Error('45 is not shown'));
    await page.setContent(PAGES[key].fault);
    await redUntilFixed(key, page, failed);
    await expect(redUntilFixed(key, page, () => Promise.resolve())).rejects.toThrow('is fixed');
    for (const other of [PAGES[key].wrongPrice, '<h1>خطأ</h1>']) {
      await page.setContent(other);
      await expect(redUntilFixed(key, page, failed), other).rejects.toThrow('45 is not shown');
    }
  });
