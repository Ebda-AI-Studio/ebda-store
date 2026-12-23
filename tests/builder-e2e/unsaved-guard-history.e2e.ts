/**
 * The unsaved-changes guard and the browser history, with the real router in a real browser (jsdom orders popstate listeners
 * and aims history steps differently): one Back after a save is never a dead press, and address and screen always agree.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import enMessages from '../../apps/admin/src/i18n/messages/en.json';

const API = `http://localhost:${process.env.MOCK_API_PORT || 4510}/api/v1`;
const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const PRODUCT = '0a0b0c0d-0000-4000-8000-0000000000b1';
const M = enMessages.orders.layout;
const S = `/stores/${STORE}`;
const FAKE_CANVAS = readFileSync(join(__dirname, 'fake-canvas.html'), 'utf8');
/** The guard tidies the history 300 ms after a save and gives a lost step 1 s. */
const TIDIED = 1_500;

// Browser history does not depend on the language: the English projects (390, 820, 1280) run it, the Arabic ones would repeat it.
test.skip(({ locale }) => locale !== 'en-US', 'same history in both languages');
test.beforeEach(async ({ page, baseURL }) => {
  await page.request.post(`${API}/__test/reset`);
  await page.context().addCookies([{ name: 'admin-lang', value: 'en', url: baseURL! }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  await page.route('https://e2e-store.ebda.app/**', r =>
    r.fulfill({ contentType: 'text/html', body: FAKE_CANVAS })
  );
});

const search = (page: Page) => new URL(page.url()).search;
/** The two choices of the language settings page (the admin's own switches are radio groups too). */
const languages = (page: Page) =>
  page.getByRole('radiogroup', { name: 'Default Storefront Language' }).getByRole('radio');
const path = (page: Page) => new URL(page.url()).pathname;
type NextWindow = Window & { next: { router: { push: (href: string) => void } } };
const push = (page: Page, href: string) =>
  page.evaluate(h => (window as unknown as NextWindow).next.router.push(h), href);

async function openEditor(page: Page, query = '') {
  await page.goto(`${S}/builder${query}`);
  await expect(page.getByTestId('builder')).toBeVisible({ timeout: 60_000 });
}
async function editAndSave(page: Page) {
  // the tree is a closed drawer on a phone
  if (!(await page.getByTestId('tree-group-template').isVisible()))
    await page.getByRole('button', { name: 'Structure' }).first().click();
  await page.getByTestId('tree-select-product-related').press('Alt+ArrowUp');
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${API}/__test/state?page=product`)).json()).data.saves
    )
    .toBe(1);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}

for (const how of ['replace', 'push'] as const)
  test(`a switch (${how}) that lands between the guard's step back and its arrival: address and screen agree`, async ({
    page,
  }) => {
    // The instant is a few milliseconds wide, so the test makes it: the guard's back() is held and given to the browser
    // right before the router writes the new address.
    await page.addInitScript(() => {
      if (window.top !== window) return;
      const w = window as unknown as {
        __held: boolean;
        __raced: boolean;
        __adminSilentBack?: { expiry: number };
      };
      const back = History.prototype.back;
      History.prototype.back = function () {
        // The guard gives a step 1 s to arrive (a real browser needs milliseconds). The test now decides when this one
        // arrives, so it stops that clock: a slow server answer must not make the guard give the step up.
        clearTimeout(w.__adminSilentBack?.expiry);
        w.__held = true;
      };
      for (const k of ['pushState', 'replaceState'] as const) {
        const real = History.prototype[k];
        History.prototype[k] = function (this: History, ...a: Parameters<typeof real>) {
          if (w.__held && String(a[2]).includes('page=cart')) {
            w.__held = false;
            w.__raced = true;
            back.call(this);
          }
          return real.apply(this, a);
        };
      }
    });
    await openEditor(page, '?page=product');
    // the answer for the new page is ready and is handed over as soon as the guard has called back()
    await page.route(
      url => url.pathname.endsWith('/builder') && url.searchParams.has('_rsc'),
      async route => {
        const response = await route.fetch();
        await page.waitForFunction(() => (window as unknown as { __held: boolean }).__held);
        // Slower than the step's 1 s on purpose, as on a busy CI machine: every run proves the clock above is stopped.
        await page.waitForTimeout(1_500);
        await route.fulfill({ response });
      }
    );
    await editAndSave(page);
    if (how === 'replace') await page.getByTestId('page-switcher').selectOption('cart');
    else await push(page, `${S}/builder?page=cart`);
    await expect(page.getByTestId('page-switcher')).toHaveValue('cart');
    await page.waitForTimeout(TIDIED);
    expect(await page.evaluate(() => (window as unknown as { __raced: boolean }).__raced)).toBe(
      true
    );
    expect(search(page)).toBe('?page=cart');
    await expect(page.getByTestId('page-switcher')).toHaveValue('cart');
    if (how === 'push') {
      await page.unroute(() => true);
      await page.evaluate(() => window.history.go(-1));
      await expect(page.getByTestId('page-switcher')).toHaveValue('product');
      expect(search(page)).toBe('?page=product');
    }
  });

test('theme: edit, save, one Back leaves the editor', async ({ page }) => {
  await page.goto(`${S}/language`);
  await expect(languages(page).first()).toBeVisible({ timeout: 60_000 });
  await push(page, `${S}/builder`);
  await expect(page.getByTestId('builder')).toBeVisible({ timeout: 60_000 });
  if (!(await page.locator('#builder-tab-theme').isVisible()))
    await page.getByRole('button', { name: 'Structure' }).first().click();
  await page.locator('#builder-tab-theme').click();
  await page.getByTestId('theme-advanced').getByRole('button').first().click();
  await page.getByRole('button', { name: M.fonts.addGoogleFont }).click();
  await page.getByLabel(M.fonts.familyNameLabel).fill('Tajawal');
  await page.getByRole('button', { name: M.fonts.addFont, exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(`${API}/__test/state`)).json()).data.saves)
    .toBeGreaterThan(0);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  await page.waitForTimeout(TIDIED);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${S}/language$`));
  await expect(languages(page).first()).toBeVisible();
});

test('settings: edit, save, one Back opens the previous page', async ({ page }) => {
  await openEditor(page);
  await push(page, `${S}/language`);
  await expect(languages(page).first()).toBeVisible({ timeout: 60_000 });
  await page.route(`${API}/stores/${STORE}`, (r, req) =>
    req.method() === 'PUT'
      ? r.fulfill({
          json: { success: true, data: {} },
          headers: {
            'Access-Control-Allow-Origin': new URL(page.url()).origin,
            'Access-Control-Allow-Credentials': 'true',
          },
        })
      : r.fallback()
  );
  await languages(page).and(page.locator('[aria-checked="false"]')).click();
  const bar = page.getByRole('region', { name: enMessages.components.stickySaveBar.regionLabel });
  await bar.getByRole('button').last().click();
  await expect(bar).toHaveCount(0); // saved: the bar is gone
  await page.waitForTimeout(TIDIED);
  await page.goBack();
  await expect(page.getByTestId('builder')).toBeVisible();
  expect(path(page)).toBe(`${S}/builder`);
});

test('product form: save opens the list, one Back opens the form again, one more the page before', async ({
  page,
  baseURL,
}) => {
  const product = {
    id: PRODUCT,
    storeId: STORE,
    slug: 'test-shirt',
    name: 'Test shirt',
    nameAr: 'قميص تجربة',
    description: 'A shirt',
    descriptionAr: 'قميص',
    price: 45000,
    quantity: 5,
    status: 'active',
    images: [],
    variants: [],
    options: [],
    tags: [],
  };
  const answer = (status: number, body: unknown) => ({
    status,
    contentType: 'application/json',
    headers: {
      'Access-Control-Allow-Origin': baseURL!,
      'Access-Control-Allow-Credentials': 'true',
    },
    body: JSON.stringify(body),
  });
  await openEditor(page);
  let saves = 0;
  // cards without a fixture show their own error state (the shared mock's `{}` crashes some of them)
  await page.route(new RegExp(`/api/v1/stores/${STORE}/`), r => {
    const method = r.request().method();
    if (method === 'OPTIONS') return r.fallback();
    const p = new URL(r.request().url()).pathname.split(STORE)[1];
    if (p === `/products/${PRODUCT}`) {
      if (method !== 'GET') saves++;
      return r.fulfill(answer(200, { success: true, data: { product } }));
    }
    if (p === '/categories') return r.fallback();
    return r.fulfill(answer(404, { success: false, error: { code: 'NOT_FOUND', message: 'x' } }));
  });
  await push(page, `${S}/products/${PRODUCT}/edit`);
  const save = page.getByRole('button', { name: 'Save product' });
  await expect(save).toBeVisible({ timeout: 60_000 });
  await page.locator('input[value="Test shirt"]').first().fill('Test shirt 2');
  await save.click();
  await expect(page).toHaveURL(new RegExp(`${S}/products(\\?|$)`), { timeout: 30_000 });
  expect(saves).toBe(1);
  await page.waitForTimeout(TIDIED);
  await page.goBack();
  await expect(save).toBeVisible({ timeout: 30_000 });
  expect(path(page)).toBe(`${S}/products/${PRODUCT}/edit`);
  await page.waitForTimeout(500);
  await page.goBack();
  await expect(page.getByTestId('builder')).toBeVisible({ timeout: 30_000 });
  expect(path(page)).toBe(`${S}/builder`);
});
