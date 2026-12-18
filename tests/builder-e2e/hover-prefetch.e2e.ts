/**
 * Link intent prefetch with the REAL sidebar, in a real browser: hovering a link, focusing it by keyboard, or starting a touch on it
 * sends the request for the texts of the page it opens BEFORE any click, so the first visit shows no wait.
 */
import { test, expect, type Page } from '@playwright/test';

const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}/api/v1`;
const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const S = `/stores/${STORE}`;

test.skip(({ locale }) => locale !== 'en-US', 'same behaviour in both languages');

async function open(page: Page, baseURL: string) {
  await page.request.post(`${API}/__test/reset`);
  await page.context().addCookies([{ name: 'admin-lang', value: 'en', url: baseURL }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  const asked: string[] = [];
  page.on('request', r => {
    const u = new URL(r.url());
    if (u.pathname === '/api/i18n') asked.push(decodeURIComponent(u.searchParams.get('n') ?? ''));
  });
  await page.goto(`${S}/orders`);
  await expect(page.locator('main').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  asked.length = 0; // whatever the first page itself needed
  return asked;
}

const sidebarLink = (page: Page, name: string) =>
  page.locator('aside, nav').getByRole('link', { name, exact: true }).first();

for (const name of ['Analytics', 'Inventory', 'Marketing and offers']) {
  test.describe(`${name}`, () => {
    test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, 'the sidebar is in view at 1280');
    test('hover sends the texts request before any click', async ({ page, baseURL }) => {
      const asked = await open(page, baseURL!);
      await sidebarLink(page, name).hover();
      await expect.poll(() => asked.length, { timeout: 1200 }).toBeGreaterThan(0);
    });
    test('keyboard focus sends the texts request before any click', async ({ page, baseURL }) => {
      const asked = await open(page, baseURL!);
      await sidebarLink(page, name).focus();
      await expect.poll(() => asked.length, { timeout: 1200 }).toBeGreaterThan(0);
    });
  });
}

test.describe('a pointer that sweeps down the menu and rests on a link', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, 'the sidebar is in view at 1280');
  test('the resting link is asked for once the slot is free, before any click', async ({
    page,
    baseURL,
  }) => {
    // texts take 900 ms (a cold server): the first hover's request is still open while the pointer reaches the last link
    await page.route('**/api/i18n?**', async r => {
      await new Promise(res => setTimeout(res, 900));
      await r.continue();
    });
    const asked = await open(page, baseURL!);
    for (const name of ['Catalog', 'Store look', 'Sales', 'Inventory'])
      await sidebarLink(page, name).hover();
    await sidebarLink(page, 'Marketing and offers').hover();
    await expect.poll(() => new Set(asked).size, { timeout: 4000 }).toBeGreaterThanOrEqual(2);
  });
});

test.describe('phone', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) !== 390, 'touch on a phone');
  test.use({ hasTouch: true });
  test('touch start on a link sends the texts request before the tap ends', async ({
    page,
    baseURL,
  }) => {
    const asked = await open(page, baseURL!);
    await page.getByRole('button', { name: 'Open sidebar' }).click();
    const link = sidebarLink(page, 'Analytics');
    await expect(link).toBeVisible();
    // the start of a touch, without the end: nothing is tapped
    await link.dispatchEvent('touchstart');
    await expect.poll(() => asked.length, { timeout: 1200 }).toBeGreaterThan(0);
  });
});
