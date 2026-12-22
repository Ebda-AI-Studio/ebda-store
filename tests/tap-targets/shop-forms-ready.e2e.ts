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
const gestures = ['keyboard', 'pointer'] as const;

for (const path of [
  '/auth/login',
  '/auth/register',
  '/auth/forgot-password',
  '/auth/reset-password?token=t',
  '/affiliate', // the feature row comes from scripts/tap-targets/seed-fixtures.sql
]) {
  for (const gesture of gestures) {
    if (!inThisPart()) continue;
    test(`${path}: ${gesture} does not send when files never arrive`, async ({ page }) => {
      await page.goto(`${ORIGIN}${path}`); // compiled once, so the next load is only about the blocked files
      await page.route('**/_next/static/**', r => r.abort());
      const seen = watchAddresses(page);
      await page.goto(`${ORIGIN}${path}`, { waitUntil: 'commit' });
      const form = formOf(page).first();
      // Every one of these forms is in the server HTML. One that is missing is a failure: nothing would be checked below.
      await expect(form, `the form of ${path} is in the server HTML`).toBeVisible();
      const fields = form.locator('input:not([type=hidden]):not([type=checkbox])');
      const n = await fields.count();
      expect(n).toBeGreaterThan(0);
      for (let i = 0; i < n; i++) {
        const type = await fields.nth(i).getAttribute('type');
        await fields.nth(i).fill(type === 'email' ? `${TYPED}@example.com` : TYPED);
      }
      for (const box of await form.locator('input[type=checkbox]').all())
        await box.check({ force: true });
      const submit = form.locator('[type=submit]').first();
      await expect(submit).toBeVisible();
      await expect(submit).toBeDisabled();
      if (gesture === 'keyboard') await fields.nth(n - 1).press('Enter');
      else await submit.click({ force: true });
      await expect(page.locator('.page-not-ready')).toBeVisible({ timeout: 10_000 });
      expect(
        seen.filter(u => u.includes(TYPED) || /\/api\/page-not-ready(?:[?#]|$)/.test(u))
      ).toEqual([]);
    });
  }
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
  test('checkout: a seeded cart renders a shipping form and only search may use GET', async ({
    page,
  }) => {
    await page.context().addCookies([
      {
        name: 'force-cookie-consent',
        value: encodeURIComponent(
          JSON.stringify({ marketing: false, v: 1, ts: '2026-10-07T00:00:00Z' })
        ),
        url: ORIGIN,
      },
      // The language comes from the cookie: /en/ addresses exist only where language-in-URL is switched on, not in this job.
      { name: 'force-language', value: 'en', url: ORIGIN },
    ]);
    const product = await page.goto(`${ORIGIN}/products/silk-shawl`);
    expect(product?.status(), 'seeded product document').toBe(200);
    // Add to cart is in the server HTML, enabled, before React listens to it: a click until then is lost and no
    // request ever leaves. Wait for React, and record how long the button was still dead after the load event.
    const loaded = Date.now();
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="pdp-add"]');
      return !!button && Object.keys(button).some(key => key.startsWith('__reactProps$'));
    });
    const dead = Date.now() - loaded;
    console.log(`add to cart was still dead ${dead} ms after the load event (next dev)`);
    test.info().annotations.push({ type: 'add-to-cart-dead-ms', description: String(dead) });
    const [cartAdded] = await Promise.all([
      page.waitForResponse(
        r =>
          r.request().method() === 'POST' &&
          /\/public\/cart\/items$/.test(new URL(r.url()).pathname)
      ),
      page.getByTestId('pdp-add').first().click(),
    ]);
    expect(cartAdded.ok(), 'the seeded product was added to the cart').toBe(true);

    const checkout = await page.goto(`${ORIGIN}/checkout`);
    expect(checkout?.status(), 'checkout document').toBe(200);
    await expect(page).toHaveURL(/\/checkout\/?$/);
    const shipping = page.locator('form#checkout-shipping-form');
    await expect(shipping.locator('input[autocomplete="given-name"]')).toBeVisible();
    await expect(shipping).toHaveAttribute('method', /^post$/i);

    // The cart loads in the browser. Check both the initial document and the forms it renders.
    const nonPostForms = await page.evaluate(
      html => {
        const server = new DOMParser().parseFromString(html, 'text/html');
        return [server, document].flatMap(doc =>
          Array.from(doc.querySelectorAll<HTMLFormElement>('form:not([role="search"])'))
            .filter(form => form.method !== 'post')
            .map(form => form.outerHTML.split('>')[0])
        );
      },
      await checkout!.text()
    );
    expect(nonPostForms).toEqual([]);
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
