/**
 * The connection drops while a merchant works in the admin, in a real browser: at page load the page waits and then opens by
 * itself, an open product form keeps what was typed, and nobody sees the sign-in form.
 */
import { test, expect, type Page } from '@playwright/test';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import en from '../../apps/admin/src/i18n/messages/en.json';

const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}`;
const FORM = '/stores/0a0b0c0d-0000-4000-8000-00000000e2e0/products/new';

test.skip(({ viewport }) => viewport?.width === 820, 'the phone and the desktop layout are enough');

let cut = false;
let cspErrors: string[] = [];
let copy: typeof en.common.connection;

test.beforeEach(async ({ page, baseURL }, info) => {
  const locale = info.project.metadata.locale as 'ar' | 'en';
  copy = (locale === 'ar' ? ar : en).common.connection;
  cut = false;
  cspErrors = [];
  // A blocked request fails like a cut line: make sure the line is shown for the right reason.
  page.on('console', m => {
    if (/Content Security Policy/i.test(m.text()) && m.text().includes('/auth/me'))
      cspErrors.push(m.text());
  });
  await page.context().addCookies([{ name: 'admin-lang', value: locale, url: baseURL! }]);
  await page.addInitScript(() => localStorage.setItem('hadSession', '1'));
  await page.route(`${API}/**`, route =>
    cut ? route.abort('internetdisconnected') : route.continue()
  );
  // The identity service gives no answer here, before and after the cut.
  await page.route(`${API}/accounts/**`, route => route.abort('internetdisconnected'));
});
test.afterEach(() => expect(cspErrors).toEqual([]));

const path = (page: Page) => new URL(page.url()).pathname;

async function insideTheScreen(page: Page, testId: string) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const size = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  const button = (await page.getByRole('button', { name: copy.tryNow }).boundingBox())!;
  expect(button.height).toBeGreaterThanOrEqual(44);
}

test('at page load: the page waits, says why, and opens by itself', async ({ page }, info) => {
  cut = true;
  await page.goto(FORM);
  await expect(page.getByText(copy.line)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(copy.opensByItself)).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
  await insideTheScreen(page, 'connection-page');
  await page.screenshot({ path: info.outputPath('page-load.png') });
  expect(path(page)).toBe(FORM);
  cut = false;
  await expect(page.locator('form').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('connection-page')).toHaveCount(0);
  expect(path(page)).toBe(FORM);
});

test('a long wait: the page also offers to sign in again', async ({ page }, info) => {
  cut = true;
  await page.clock.install();
  await page.goto(FORM);
  await expect(page.locator('body')).toBeVisible();
  const signIn = page.getByRole('button', { name: copy.signInAgain });
  await expect(async () => {
    await page.clock.runFor(10_000);
    await expect(signIn).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 60_000 });
  await insideTheScreen(page, 'connection-page');
  expect((await signIn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath('long-wait.png') });
  expect(path(page)).toBe(FORM);
  await signIn.click();
  await page.waitForURL(/\/login/, { timeout: 60_000 });
  await page.clock.runFor(1_000);
  await expect(page.locator('input[type=email]')).toBeVisible({ timeout: 60_000 });
});

test('while typing: the form stays, with the text, and the line goes away by itself', async ({
  page,
}, info) => {
  await page.goto(FORM);
  const field = page.locator('form input').first();
  await field.fill('Linen shirt', { timeout: 60_000 });
  const node = (await field.elementHandle())!;
  cut = true;
  await page.context().setOffline(true);
  await expect(page.getByTestId('connection-bar')).toBeVisible({ timeout: 20_000 });
  await field.pressSequentially(' blue');
  await insideTheScreen(page, 'connection-bar');
  await page.screenshot({ path: info.outputPath('typing.png') });
  expect(path(page)).toBe(FORM);
  cut = false;
  await page.context().setOffline(false);
  await expect(page.getByTestId('connection-bar')).toHaveCount(0, { timeout: 20_000 });
  expect(await node.evaluate(n => n.isConnected && (n as HTMLInputElement).value)).toBe(
    'Linen shirt blue'
  );
  expect(path(page)).toBe(FORM);
});
