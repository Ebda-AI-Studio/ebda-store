import { expect, test as base, type Page } from '@playwright/test';
import { ar, assertLocalStack } from '../first-shop-e2e/helpers';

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
export const VARIANT_PRODUCT = {
  name: 'تيشيرت قطن',
  price: 180,
  sizes: [
    { name: 'Small', nameAr: 'صغير', price: 180 },
    { name: 'Large', nameAr: 'كبير', price: 240 },
  ],
} as const;
export const COUPON = { code: 'SAFARI10', percent: 10 } as const;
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

/** How many pixels the page is wider than the screen, and the first elements that stick out. */
export const sideways = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out = [...document.body.querySelectorAll('*')]
      .filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.left + scrollX < -1 || r.right + scrollX > width + 1);
      })
      .map(e => `${e.tagName.toLowerCase()}.${(e.getAttribute('class') ?? '').slice(0, 80)}`);
    return { over: document.documentElement.scrollWidth - width, out: out.slice(0, 5) };
  });

export async function fits(page: Page) {
  const { over, out } = await sideways(page);
  const where = `${page.url().split('?')[0]} scrolls sideways: ${out.join(' | ')}`;
  expect(over, where).toBeLessThanOrEqual(1);
}

/** The first page asks a new visitor about cookies; this one refuses. */
export async function refuseCookies(page: Page) {
  const refuse = page.getByRole('button', { name: 'رفض الكل', exact: true });
  await refuse.tap();
  await expect(refuse).toBeHidden();
}

export const installNotice = (page: Page) =>
  page.getByRole('dialog', { name: ar('pwa.installHint.title') });
/** Closes the notice with its X if it is there. Whether it may be there is a check of its own. */
export async function closeInstallNotice(page: Page) {
  const notice = installNotice(page);
  if (!(await notice.isVisible())) return;
  await notice.getByRole('button', { name: ar('pwa.installHint.dismiss'), exact: true }).tap();
  await expect(notice).toBeHidden();
}
