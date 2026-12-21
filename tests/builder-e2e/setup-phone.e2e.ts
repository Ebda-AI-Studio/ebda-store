import { test, expect, type Page } from '@playwright/test';
import { billingFixture } from '../../apps/admin/src/components/billing/fixtures';

/**
 * Setup (/onboarding) on a phone, every step, Arabic and English, at 360 and 390: nothing is wider than the screen, and the main
 * button can be pressed while the REAL cookie bar is still open. Each step is reached the way a returning merchant reaches it: by
 * the first thing that is unfinished in GET /onboarding/state. Runs in the Builder E2E job.
 */
const store = {
  id: 's1',
  name: 'متجر الملابس القطنية المصرية',
  slug: 'egyptian-cotton-clothes-shop',
  status: 'inactive',
  template: 'qamar',
  look: 'qamar' as string | null,
  host: 'egyptian-cotton-clothes-shop.ebda.app',
  url: 'https://egyptian-cotton-clothes-shop.ebda.app',
  planCode: 'free',
};
const done = {
  store: store as typeof store | null,
  productCount: 1,
  codEnabled: true,
  delivery: { mode: 'one_price', feeMinor: 6050 } as { mode: string; feeMinor?: number },
  billing: billingFixture({ billingMethod: 'instapay' }) as unknown,
};
const STEPS: Array<[step: string, state: Partial<typeof done>]> = [
  ['store', { store: null }],
  ['template', { store: { ...store, look: null } }],
  ['product', { productCount: 0 }],
  ['payment', { delivery: { mode: 'none' } }],
  ['plan', { billing: billingFixture({ billingMethod: 'card', hasPaymentMethod: false }) }],
  ['live', {}],
];

/** How far the page can be moved sideways, and what sticks out (for the failure message). */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll<HTMLElement>('main *')]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 1 && (r.right > width + 1 || r.left < -1);
      })
      .filter(el => {
        // a strip that scrolls inside itself is no problem for the page
        for (let p = el.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement)
          if (getComputedStyle(p).overflowX !== 'visible') return false;
        return true;
      })
      .map(el => `${el.tagName}.${el.className}`.slice(0, 120));
    return {
      extra: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - width,
      out: out.slice(0, 6),
    };
  });

test.describe('setup on a phone', () => {
  test.beforeEach(({}, info) => {
    test.skip(!info.project.name.endsWith('-390'), 'phone widths only');
  });

  for (const width of [360, 390])
    for (const [step, state] of STEPS)
      test(`${step} step at ${width}: fits the screen, the button is free of the cookie bar`, async ({
        page,
        context,
        baseURL,
      }, info) => {
        const lang = info.project.name.startsWith('ar') ? 'ar' : 'en';
        const user = { id: 'u1', email: 'merchant.long.address@example.com', role: 'store_admin' };
        const json = (data: unknown) => ({
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data }),
        });
        await page.setViewportSize({ width, height: 780 });
        await context.addCookies([{ name: 'admin-lang', value: lang, url: baseURL! }]);
        await page.route(/\/auth\/me(\?|$)/, r => r.fulfill(json({ user })));
        await page.route(/\/onboarding\/state(\?|$)/, r =>
          r.fulfill(
            json({
              user: { email: user.email, name: 'Mona', emailVerified: true },
              ...done,
              ...state,
            })
          )
        );
        await page.goto('/onboarding', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        const index = STEPS.findIndex(s => s[0] === step) + 1;
        await expect(page.getByRole('progressbar')).toHaveAttribute(
          'aria-valuenow',
          String(index),
          {
            timeout: 30_000,
          }
        );
        const bar = page.locator('#ebda-consent');
        await expect(bar).toBeVisible({ timeout: 30_000 });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));

        expect(await sideways(page)).toEqual({ extra: 0, out: [] });
        // the name of the studio stays on one line beside the account buttons
        const brand = await page.locator('main header a span').first().boundingBox();
        expect(brand!.height, 'brand name wraps').toBeLessThan(30);

        const button = page.locator('[data-testid="step-footer"] button').last();
        for (const at of ['top', 'bottom'] as const) {
          // the setup shell scrolls inside itself (PublicShell), above the cookie bar
          await page.evaluate(y => {
            const shell = document.querySelector<HTMLElement>('[data-testid="public-shell"]')!;
            shell.scrollTop = y === 'top' ? 0 : shell.scrollHeight;
          }, at);
          await expect
            .poll(
              async () => {
                const b = (await button.boundingBox())!;
                const c = (await bar.boundingBox())!;
                return b.y >= 0 && b.y + b.height <= c.y;
              },
              { message: `the main button is above the cookie bar (${at} of the page)` }
            )
            .toBe(true);
          const b = (await button.boundingBox())!;
          // the button row and not only the button: a disabled button lets the pointer through to its row
          const free = await button.evaluate(
            (el, [x, y]) =>
              el
                .closest('[data-testid="step-footer"]')!
                .contains(document.elementFromPoint(x!, y!)),
            [b.x + b.width / 2, b.y + b.height / 2]
          );
          expect(free, `something covers the main button (${at} of the page)`).toBe(true);
          expect(b.height).toBeGreaterThanOrEqual(44);
        }
        // the end of the step is not under the fixed buttons
        const footer = (await page.locator('[data-testid="step-footer"]').boundingBox())!;
        const last = (await page.locator('main footer nav').last().boundingBox())!;
        expect(last.y + last.height, 'page end is under the buttons').toBeLessThanOrEqual(footer.y);
        await page.screenshot({ path: info.outputPath(`setup-${step}-${lang}-${width}.png`) });
      });
});
