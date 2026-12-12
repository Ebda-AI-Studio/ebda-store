import { expect, test, type Page } from '@playwright/test';
import { partPicker } from './part';

/** Asked exactly once per case, right before the case is declared (TAP-PARTS-1). */
const inThisPart = partPicker(process.env.TAP_PART);

/**
 * Forms wait for the page to be ready (packages/ui ReadyForm), on a shop: with the page's files blocked and with the files some
 * seconds late. Runs in the tap-target job, which already starts the API and a seeded shop.
 */
const ORIGIN = `http://storedemo.localhost:${process.env.TAP_PORT ?? '3400'}`;
const TYPED = 'typed-early';

function watchAddresses(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', r => seen.push(r.url()));
  page.on('framenavigated', f => seen.push(f.url()));
  return seen;
}
const formOf = (page: Page) =>
  page.locator('form').filter({ has: page.locator('input[type=email], input[type=password]') });

for (const path of [
  '/auth/login',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/reset-password?token=t',
  '/affiliate', // the feature row comes from scripts/tap-targets/seed-fixtures.sql
]) {
  if (!inThisPart()) continue;
  test(`${path}: the page's files never arrive`, async ({ page }) => {
    await page.goto(`${ORIGIN}${path}`); // compiled once, so the next load is only about the blocked files
    await page.route('**/_next/static/**', r => r.abort());
    const seen = watchAddresses(page);
    await page.goto(`${ORIGIN}${path}`, { waitUntil: 'commit' });
    const form = formOf(page).first();
    // Every one of these forms is in the server HTML. One that is missing is a failure: nothing would be checked below.
    await expect(form, `the form of ${path} is in the server HTML`).toBeVisible();
    const fields = form.locator('input:not([type=hidden]):not([type=checkbox])');
    const n = await fields.count();
    for (let i = 0; i < n; i++) {
      const type = await fields.nth(i).getAttribute('type');
      await fields.nth(i).fill(type === 'email' ? `${TYPED}@example.com` : TYPED);
    }
    for (const box of await form.locator('input[type=checkbox]').all())
      await box.check({ force: true });
    await fields.nth(n - 1).press('Enter');
    await page.waitForTimeout(500);
    if (await form.isVisible())
      await form
        .locator('[type=submit]')
        .first()
        .click({ force: true, timeout: 3000 })
        .catch(() => {});
    await page.waitForTimeout(500);
    expect(seen.filter(u => u.includes(TYPED))).toEqual([]);
    await expect(page.locator('.page-not-ready')).toBeVisible({ timeout: 10_000 });
  });
}

if (inThisPart())
  test('sign-in with the files some seconds late: typed text stays', async ({ page }) => {
    await page.goto(`${ORIGIN}/auth/login`);
    await page.route('**/_next/static/**', async r => {
      await new Promise(done => setTimeout(done, 3000));
      await r.continue();
    });
    const seen = watchAddresses(page);
    await page.goto(`${ORIGIN}/auth/login`, { waitUntil: 'commit' });
    const form = formOf(page).first();
    await form.locator('input[type=email]').fill(`${TYPED}@example.com`);
    await form.locator('input[type=password]').fill(TYPED);
    await form.locator('input[type=password]').press('Enter');
    await expect(form.locator('[type=submit]').first()).toBeEnabled({ timeout: 90_000 });
    await form.locator('input[type=password]').press('End');
    await form.locator('input[type=password]').pressSequentially('1'); // a render: unsynced text would be erased here
    await expect(form.locator('input[type=email]')).toHaveValue(`${TYPED}@example.com`);
    await expect(form.locator('input[type=password]')).toHaveValue(`${TYPED}1`);
    expect(seen.filter(u => u.includes(TYPED))).toEqual([]);
  });

if (inThisPart())
  test('checkout: every form in the server HTML that is not a search is sent with post', async ({
    request,
  }) => {
    const html = await (await request.get(`${ORIGIN}/checkout`)).text();
    const forms = html.match(/<form[^>]*>/g) ?? [];
    expect(forms.filter(f => !/method="(post|get)"|role="search"/.test(f))).toEqual([]);
  });

if (inThisPart())
  test('an old address with fields is cleaned, and a direct send gets a page', async ({
    page,
    request,
  }) => {
    await page.goto(`${ORIGIN}/auth/login?email=${TYPED}&password=${TYPED}&next=1`);
    expect(page.url()).not.toContain(TYPED);
    const res = await request.post(`${ORIGIN}/api/page-not-ready`, { form: { password: TYPED } });
    expect(res.status()).toBe(200);
    expect(await res.text()).not.toContain(TYPED);
  });
