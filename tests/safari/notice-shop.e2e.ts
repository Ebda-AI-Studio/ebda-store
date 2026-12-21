/**
 * The cookie notice mounts late. A tap aimed at the page at the moment it appears must reach the page, and must never answer
 * the notice (seen on a phone: "Sign in" became "Reject all"). Matched by the shopper project (`shop.e2e.ts`).
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { open, PRODUCTS, SHOP, test } from './phone';

/**
 * Keeps the notice away until `appearUnder` lets it in: the fonts never report ready and its 1.2 s fallback is held. The 500 ms
 * timer that arms it afterwards is held too, so a slow runner still taps inside that window.
 */
async function holdNotice(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { letNoticeIn: () => void };
    const real = window.setTimeout.bind(window);
    const held: Array<() => void> = [];
    let letIn = false;
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 1200) return (held.push(fn), 0);
      if (ms === 500 && letIn) return 0; // never arms
      return real(fn, ms, ...rest);
    }) as typeof window.setTimeout;
    Object.defineProperty(document.fonts, 'ready', { value: new Promise(() => {}) });
    w.letNoticeIn = () => {
      letIn = true;
      held.splice(0).forEach(fn => fn());
    };
  });
}

/** Lets the notice in, puts the middle of `target` under it, and returns that point. The page remembers what a tap clicks. */
async function appearUnder(target: Locator) {
  return target.evaluate(async el => {
    const w = window as unknown as { letNoticeIn: () => void; tapped?: boolean };
    w.tapped = undefined;
    document.addEventListener(
      'click',
      e => {
        w.tapped = el.contains(e.target as Node);
        e.preventDefault();
      },
      { capture: true, once: true }
    );
    w.letNoticeIn();
    let bar: Element | null = null;
    while (!(bar = document.querySelector('[data-cookie-banner]')))
      await new Promise(requestAnimationFrame);
    const under = bar.getBoundingClientRect();
    const before = el.getBoundingClientRect();
    window.scrollBy({
      top: before.y + before.height / 2 - (under.y + under.height / 2),
      behavior: 'instant',
    });
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    return { x, y, covered: y > under.top && y < under.bottom };
  });
}

async function tapAsItAppears(page: Page, target: Locator) {
  const at = await appearUnder(target);
  expect(at.covered, 'the notice lies over the middle of the target').toBe(true);
  await page.touchscreen.tap(at.x, at.y);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { tapped?: boolean }).tapped))
    .toBe(true);
  const answered = (await page.context().cookies()).filter(c => c.name.includes('consent'));
  expect(answered, 'the tap did not answer the notice').toEqual([]);
  await expect(page.locator('[data-cookie-banner]')).toBeVisible();
}

test('sign-in: a tap as the notice appears reaches the button', async ({ page }) => {
  await holdNotice(page);
  await open(page, `${SHOP.origin}/auth/login`);
  const signIn = page.getByRole('button', { name: 'تسجيل الدخول', exact: true });
  await tapAsItAppears(page, signIn);
});

test('a product card: a tap as the notice appears reaches the card', async ({ page }) => {
  await holdNotice(page);
  await open(page, `${SHOP.origin}/products`);
  const card = page
    .getByRole('main')
    .getByRole('link', { name: new RegExp(PRODUCTS[0].name) })
    .first();
  await tapAsItAppears(page, card);
});

test('the main button of sign-in and sign-up can be scrolled above an unanswered notice', async ({
  page,
}) => {
  for (const [path, name] of [
    ['/auth/login', 'تسجيل الدخول'],
    ['/auth/register', 'إنشاء حساب'],
  ] as const) {
    await open(page, `${SHOP.origin}${path}`);
    const bar = page.locator('[data-cookie-banner]');
    await expect(bar).toBeVisible();
    const button = page.getByRole('button', { name, exact: true });
    await page.evaluate(() =>
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
    );
    const [b, n] = [await button.boundingBox(), await bar.boundingBox()];
    expect(b!.y + b!.height, path).toBeLessThanOrEqual(n!.y + 1);
  }
});
