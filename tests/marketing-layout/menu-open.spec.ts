/**
 * The open Menu (Ruling SITES-MENU-1). On 2026-12-08 the product bar's links were painted over the Menu's first heading up to
 * 799px: the bar's fade (a mask) made it a layer of its own, above a Menu that had none. So this asks the browser what is
 * really on top at every row of the open Menu, and checks what a Menu owes: the page behind stays put, Esc and the button
 * close it, focus goes back to the button, and it opens and closes without JavaScript.
 */
import { test, expect, type Page } from '@playwright/test';

const PAGES = ['/', '/en/', '/whatsapp/', '/en/whatsapp/', '/contact/', '/en/contact/'];
const SIZES = [
  [360, 740],
  [390, 844],
  [600, 900],
  [799, 900],
  [820, 1000],
  [1199, 800],
] as const;
const button = 'details.nav-menu > summary';
const panel = 'details.nav-menu > ul';
const isOpen = (page: Page) =>
  page.locator('details.nav-menu').evaluate(d => (d as HTMLDetailsElement).open);

/** Rows of the open Menu that are not the top-most thing at their own start, middle or end. */
const coveredRows = (page: Page) =>
  page.locator(panel).evaluate(ul => {
    const bad: string[] = [];
    let seen = 0;
    for (const e of ul.querySelectorAll('p, a, input, button')) {
      if (!e.getClientRects().length) continue;
      e.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = e.getBoundingClientRect();
      seen++;
      for (const x of [r.left + 3, r.left + r.width / 2, r.right - 3]) {
        const top = document.elementFromPoint(x, r.top + r.height / 2);
        if (!top || !ul.contains(top))
          bad.push(`${e.textContent} under ${top?.className || top?.tagName}`);
      }
    }
    return { bad, seen };
  });

for (const [width, height] of SIZES) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height } });
    for (const path of PAGES) {
      test(`${path}: nothing is painted over the open Menu`, async ({ page }) => {
        await page.goto(path, { waitUntil: 'load' });
        await page.locator(button).click();
        const { bad, seen } = await coveredRows(page);
        expect(seen).toBeGreaterThanOrEqual(10);
        expect(bad).toEqual([]);
        // edge to edge, and the button stands at the outer edge of the bar. Edge = the layout width: where the scrollbar
        // takes room (Linux CI, a desktop window) `scrollbar-gutter: stable` keeps it while the Menu is open.
        // Read from a box the layout produced: clientWidth may not subtract a reserved gutter that holds no scrollbar.
        const edge = await page.evaluate(() => document.body.getBoundingClientRect().width);
        expect(width - edge).toBeLessThanOrEqual(20); // a scrollbar, not a narrowed page
        const box = (await page.locator(panel).boundingBox())!;
        expect([box.x, box.width]).toEqual([0, edge]);
        const b = (await page.locator(button).boundingBox())!;
        const gap = path.startsWith('/en') ? edge - (b.x + b.width) : b.x;
        expect(gap).toBeLessThanOrEqual(16);
      });
    }
  });
}

test.describe('behaviour', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the page behind does not scroll; Esc closes and focus returns; it scrolls again', async ({
    page,
  }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.locator(button).focus();
    await page.keyboard.press('Enter');
    expect(await isOpen(page)).toBe(true);
    await page.mouse.move(200, 500);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('.nav-menu > ul'))).toBe(
      true
    );
    await page.keyboard.press('Escape');
    expect(await isOpen(page)).toBe(false);
    await expect(page.locator(button)).toBeFocused();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  });

  test('a tap on the dimmed page closes it and follows no link', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1000 });
    await page.goto('/', { waitUntil: 'networkidle' });
    const url = page.url();
    await page.locator(button).click();
    await page.mouse.click(700, 640);
    await expect.poll(() => isOpen(page)).toBe(false);
    expect(page.url()).toBe(url);
  });

  test('an open Menu does not lock a wide window, where it is not shown', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.locator(button).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)
    ).not.toBe('hidden');
  });

  test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false });
    test('the button opens and closes it', async ({ page }) => {
      await page.goto('/contact/');
      await page.locator(button).click();
      await expect(page.locator(panel)).toBeVisible();
      await page.locator(button).click();
      await expect(page.locator(panel)).toBeHidden();
    });
  });
});
