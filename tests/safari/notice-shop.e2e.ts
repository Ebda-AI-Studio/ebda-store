/**
 * The cookie notice mounts late. A tap aimed at the page at the moment it appears must never answer it (seen on a phone:
 * "Sign in" became "Reject all"), and must not fall through to what is behind it. Matched by the shopper project (`shop.e2e.ts`).
 * Nothing here depends on the runner's speed: the notice's two timers are held and released by the test.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { open, PRODUCTS, SHOP, test } from './phone';

type Held = { letNoticeIn: () => void; armNotice: () => void; clicked: number };

/** The notice waits for `letNoticeIn` (fonts never ready, 1.2 s fallback held) and stays unarmed until `armNotice`. */
async function holdNotice(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Held;
    const real = window.setTimeout.bind(window);
    const mount: Array<() => void> = [];
    const arm: Array<() => void> = [];
    let letIn = false;
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      // `load` does not mean the notice has set its timer yet (React runs its effects later). Set after the release, it runs
      // at once; holding it then left the notice waiting for a release that had already happened.
      if (ms === 1200) return letIn ? real(fn, 0) : (mount.push(fn), 0);
      if (ms === 500 && letIn) return (arm.push(fn), 0);
      return real(fn, ms, ...rest);
    }) as typeof window.setTimeout;
    Object.defineProperty(document.fonts, 'ready', { value: new Promise(() => {}) });
    w.letNoticeIn = () => {
      letIn = true;
      mount.splice(0).forEach(fn => fn());
    };
    w.armNotice = () => arm.splice(0).forEach(fn => fn());
  });
}

/**
 * Lets the notice in, scrolls `target` behind its "Reject" button and returns that button's middle: the worst place for a tap
 * that was already on its way. Clicks outside the notice are counted.
 */
async function appearOver(page: Page, target: Locator) {
  const at = await page.evaluate(async () => {
    const w = window as unknown as Held;
    w.clicked = 0;
    document.addEventListener(
      'click',
      e => {
        if (!(e.target as Element).closest('[data-cookie-banner]')) w.clicked += 1;
        e.preventDefault();
      },
      true
    );
    w.letNoticeIn();
    let reject: Element | null = null;
    while (!(reject = document.querySelector('[data-consent="reject"]')))
      await new Promise(requestAnimationFrame);
    const r = reject.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  // A list swaps its placeholders for the real cards while we look: find the target again until it really is at that height.
  await expect(async () => {
    const behind = await target.evaluate((el, y) => {
      // A short page cannot scroll an element down to the notice: give it a screen of room above and below first.
      document.body.style.paddingBlock = `${window.innerHeight}px`;
      const before = el.getBoundingClientRect();
      window.scrollBy({ top: before.y + before.height / 2 - y, behavior: 'instant' });
      const after = el.getBoundingClientRect();
      return y > after.top && y < after.bottom;
    }, at.y);
    expect(behind, 'the target is behind the notice').toBe(true);
  }).toPass({ timeout: 10_000 });
  return at;
}

const consent = async (page: Page) =>
  (await page.context().cookies()).filter(c => c.name.includes('consent'));

async function tapAsItAppears(page: Page, target: Locator) {
  const at = await appearOver(page, target);
  await expect(page.locator('[data-cookie-arming]')).toHaveCount(1);
  await page.touchscreen.tap(at.x, at.y);
  expect(await consent(page), 'the tap did not answer the notice').toEqual([]);
  expect(await page.evaluate(() => (window as unknown as Held).clicked), 'nor reach the page').toBe(
    0
  );
  await expect(page.locator('[data-cookie-banner]')).toBeVisible();

  // armed, the same tap is a real answer
  await page.evaluate(() => (window as unknown as Held).armNotice());
  await expect(page.locator('[data-cookie-arming]')).toHaveCount(0);
  await page.locator('[data-consent="reject"]').tap();
  await expect(page.locator('[data-cookie-banner]')).toHaveCount(0);
}

test('sign-in: a tap as the notice appears does not answer it', async ({ page }) => {
  await holdNotice(page);
  await open(page, `${SHOP.origin}/auth/login`);
  await tapAsItAppears(page, page.getByRole('button', { name: 'تسجيل الدخول', exact: true }));
});

test('a product card: a tap as the notice appears does not answer it', async ({ page }) => {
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
    await expect(page.locator('html[data-cookie-bar]')).toHaveCount(1);
    const button = page.getByRole('button', { name, exact: true });
    await page.evaluate(() =>
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
    );
    const [b, n] = [await button.boundingBox(), await bar.boundingBox()];
    expect(b!.y + b!.height, path).toBeLessThanOrEqual(n!.y + 1);
  }
});
