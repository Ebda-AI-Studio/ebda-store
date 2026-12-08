import { expect, test as base, type Page } from '@playwright/test';
import { assertLocalStack } from '../first-shop-e2e/helpers';

const run = process.env.SAFARI_RUN!;
export const SHOP = {
  name: 'Dokkan Safari',
  slug: `safari-${run}`,
  origin: `https://safari-${run}.myebda.com`,
  handle: 'safari-owner@instapay',
};
export const PRODUCTS = [
  { name: 'شنطة قماش', price: 300 },
  { name: 'محفظة جلد', price: 120 },
  { name: 'ميدالية نحاس', price: 80 },
] as const;
export const DELIVERY = 45;
export const PASSWORD = 'Str0ng!Passw0rd-safari';
export const address = (who: string) => `${who}-${run}@first-shop.example`;

/** A page on the local stack. A script error on any page fails the test. */
export const test = base.extend<{ scriptErrors: string[] }>({
  scriptErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', e => {
        // WebKit also reports a request that the next page cut off in these words. To the page's OWN address that can never be a real refusal,
        // so only those are left out.
        const host = new URL(page.url()).host;
        if (host && e.message.endsWith('due to access control checks.') && e.message.includes(host))
          return;
        errors.push(`${page.url().split('?')[0]}: ${e.message}`);
      });
      await assertLocalStack(page);
      await page.context().clearCookies();
      await use(errors);
      expect(errors, 'script errors on the pages').toEqual([]);
    },
    { auto: true },
  ],
});

/** Opens an Arabic page that answers and does not scroll sideways. */
export async function open(page: Page, url: string) {
  const res = await page.goto(url, { waitUntil: 'load' });
  expect(res?.status(), url).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await fits(page);
}

export async function fits(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(over, `${page.url().split('?')[0]} scrolls sideways`).toBeLessThanOrEqual(1);
}
