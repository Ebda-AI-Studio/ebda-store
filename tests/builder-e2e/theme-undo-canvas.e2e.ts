import { test, expect, type Page, type FrameLocator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * One-click theme choice on a store with no pending theme (the state after every publish): preset, Undo, Redo (#1524 review).
 * The canvas must be handed the document each time: with the preset's colours, then WITHOUT any pending theme (the real canvas
 * then repaints the committed theme: apps/web/src/contexts/PreviewThemeOverride.undo.test.tsx on the real StoreProvider),
 * then with the colours again. This fake canvas only records the document it is sent; it does not paint.
 */
const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}/api/v1`;
const STORE_ID = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const CANVAS_ORIGIN = 'https://e2e-store.ebda.app';
const FAKE_CANVAS = readFileSync(join(__dirname, 'fake-canvas.html'), 'utf8');

const canvas = (page: Page): FrameLocator => page.frameLocator('[data-testid="builder-canvas"]');
const lang = () => (test.info().project.name.startsWith('ar') ? 'ar' : 'en');
const narrow = (page: Page) => (page.viewportSize()?.width ?? 1280) < 1024;

test.beforeEach(() => {
  const n = test.info().project.name;
  test.skip(!(n.endsWith('-390') || n.endsWith('-1280')), 'measured at 390 and 1280 only');
});

test('preset, Undo, Redo: the canvas gets the colours, then no pending theme, then the colours again', async ({
  page,
}) => {
  await page.request.post(`${API}/__test/reset`); // no pending theme: the state after a publish
  await page
    .context()
    .addCookies([{ name: 'admin-lang', value: lang(), url: 'http://localhost:3101' }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  await page.route(`${CANVAS_ORIGIN}/**`, r =>
    r.fulfill({ contentType: 'text/html', body: FAKE_CANVAS })
  );
  await page.goto(`/stores/${STORE_ID}/builder`);
  await expect(page.getByTestId('builder')).toBeVisible({ timeout: 60_000 });
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });

  const themeOfCanvas = () =>
    canvas(page)
      .locator('body')
      .evaluate(
        () =>
          (window as unknown as { __doc?: { theme?: Record<string, unknown> } }).__doc?.theme ?? {}
      );
  expect(Object.keys(await themeOfCanvas())).toEqual([]);

  if (narrow(page))
    await page
      .getByRole('button', { name: lang() === 'ar' ? 'الهيكل' : 'Structure' })
      .first()
      .click();
  await page.getByRole('tablist').first().getByRole('tab').nth(1).click(); // the theme tab
  await expect(page.getByTestId('theme-settings')).toBeVisible();

  await page.getByTestId('preset-night-gold').click();
  await expect.poll(async () => Object.keys(await themeOfCanvas()).length).toBeGreaterThan(0);
  const painted = await themeOfCanvas();

  await page.getByTestId('undo').click();
  await expect.poll(async () => Object.keys(await themeOfCanvas())).toEqual([]);

  await page.getByTestId('redo').click();
  await expect.poll(themeOfCanvas).toEqual(painted);
});
