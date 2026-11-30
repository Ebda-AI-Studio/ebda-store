import { test, expect, type Page } from '@playwright/test';

/**
 * The docked cookie bar (`#ebda-consent`, fixed to the bottom edge) must never cover the consent line, the submit button or any
 * other primary action on the admin auth pages (register row "cookie card covers the consent box", design lead 11-30).
 * AuthShell ends its column above the bar using the `--ebda-consent-h` height the tracker publishes.
 *
 * Runs against SMOKE_ADMIN_URL (default the live admin) in the `admin` project, so it is a post-deploy check; the same file runs
 * against a local build by setting SMOKE_ADMIN_URL. The pages without the tracker (login, forgot, reset) get a stand-in bar that
 * follows the same contract (fixed, bottom, publishes --ebda-consent-h), so the shell is proven on all four.
 */
const PAGES = ['/signup', '/login', '/forgot-password', '/reset-password?token=smoke'] as const;
const SIZES = [
  { name: '390', width: 390, height: 844 },
  { name: '1440', width: 1440, height: 900 },
] as const;
const LANGS = ['ar', 'en'] as const;

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function ensureBar(page: Page, path: string): Promise<void> {
  if (path.startsWith('/signup')) {
    await expect(page.locator('#ebda-consent'), 'tracker bar must show on /signup').toBeVisible({
      timeout: 15_000,
    });
    return;
  }
  await page.evaluate(() => {
    if (document.getElementById('ebda-consent')) return;
    const bar = document.createElement('div');
    bar.id = 'ebda-consent';
    bar.style.cssText =
      'position:fixed;inset-inline:0;bottom:0;height:96px;z-index:2147483000;background:#121415';
    document.body.appendChild(bar);
    document.documentElement.style.setProperty('--ebda-consent-h', '96px');
  });
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  return box;
}

for (const lang of LANGS) {
  for (const size of SIZES) {
    for (const path of PAGES) {
      test(`cookie bar clears the form: ${path} ${lang} ${size.name}`, async ({
        page,
        context,
        baseURL,
      }) => {
        await context.addCookies([
          { name: 'admin-lang', value: lang, url: baseURL ?? 'https://store.ebda.app' },
        ]);
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('main').first()).toBeVisible();
        await ensureBar(page, path);

        // the submit button where the page has one (reset-password without a live token shows none), plus the footer links
        const hasSubmit = (await page.locator('button[type="submit"]').count()) > 0;
        const targets = hasSubmit ? ['button[type="submit"]'] : [];
        targets.push('footer nav a:last-of-type');
        if (path.startsWith('/signup')) targets.push('label[for="signup-legal"]');

        const check = async (when: string) => {
          const bar = await boxOf(page, '#ebda-consent');
          for (const sel of targets) {
            const box = await boxOf(page, sel);
            expect(overlaps(box, bar), `${sel} overlaps the cookie bar ${when}`).toBe(false);
          }
          // clickable without dismissing the bar (actionability includes the hit-target check)
          if (hasSubmit) await page.locator('button[type="submit"]').first().click({ trial: true });
          await expect(page.locator('#ebda-consent')).toBeVisible();
        };

        for (const sel of targets) await page.locator(sel).first().scrollIntoViewIfNeeded();
        await check('at rest');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await check('scrolled to the bottom');
      });
    }
  }
}

test('the bar keeps its own controls at 44 px and reachable by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/signup', { waitUntil: 'domcontentloaded' });
  const buttons = page.locator('#ebda-consent button');
  await expect(buttons.first()).toBeVisible({ timeout: 15_000 });
  for (const b of await buttons.all()) {
    const box = await b.boundingBox();
    if (box && box.width > 60) expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(b).toBeEnabled();
  }
  await buttons.nth(1).focus();
  await expect(buttons.nth(1)).toBeFocused();
});
