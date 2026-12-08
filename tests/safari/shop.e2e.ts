/**
 * iPhone path (playwright.safari.config.ts): add to cart, two quick adds, cart, checkout up to the last step, shopper sign-up and sign-in,
 * merchant sign-up. Every step is a tap or typed text, as on a phone. A script error on a page fails the test.
 */
import pg from 'pg';
import { expect, test, type Page } from '@playwright/test';

const WEB = process.env.SAFARI_WEB_URL ?? 'http://storedemo.localhost:3400';
const ADMIN = process.env.SAFARI_ADMIN_URL ?? 'http://localhost:3101';
const DB = process.env.SAFARI_DB_URL ?? '';
// the suite writes a shopper account and a cart: never a real address
for (const u of [WEB, ADMIN, ...(DB ? [DB] : [])])
  if (!/^(localhost|127\.0\.0\.1|[a-z0-9-]+\.localhost)$/.test(new URL(u).hostname))
    throw new Error('tests/safari runs on a local stack only');

const EMAIL = `safari-${Date.now()}@example.test`;
const PASSWORD = 'Safari-Test-2026!';

let scriptErrors: string[];
test.beforeEach(async ({ page, context }) => {
  scriptErrors = [];
  // WebKit also reports a request that the next page cut off, as "... due to access control checks". To the page's OWN address that can never be a
  // real refusal, so only those are left out.
  const cutOff = (m: string) =>
    m.endsWith('due to access control checks.') && m.includes(`/${new URL(WEB).host}/`);
  page.on('pageerror', e => {
    if (!cutOff(e.message)) scriptErrors.push(`${new URL(page.url()).pathname}: ${e.message}`);
  });
  // nothing may reach a live address: the admin asks the sign-in service for a session (the first run reached accounts.ebda.app)
  await context.route(
    u => !/^(localhost|127\.0\.0\.1|[a-z0-9-]+\.localhost)$/.test(u.hostname),
    r =>
      r.fulfill({
        status: 401,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': r.request().headers().origin ?? ADMIN,
          'access-control-allow-credentials': 'true',
        },
        body: '{"success":false}',
      })
  );
  await context.addCookies([
    { name: 'force-language', value: 'ar', url: WEB },
    { name: 'admin-lang', value: 'ar', url: ADMIN },
    {
      name: 'force-cookie-consent',
      value: encodeURIComponent(
        JSON.stringify({ marketing: false, v: 1, ts: '2026-11-10T00:00:00Z' })
      ),
      url: WEB,
    },
  ]);
});
test.afterEach(() => expect(scriptErrors, 'script errors on the pages').toEqual([]));

async function open(page: Page, url: string) {
  const res = await page.goto(url, { waitUntil: 'load' });
  expect(res?.status(), url).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(over, `${url} scrolls sideways`).toBeLessThanOrEqual(1);
}

/** Opens the first product that can be bought, with every option chosen, and returns its add button. */
async function openBuyable(page: Page) {
  await open(page, `${WEB}/products`);
  const hrefs = await page
    .locator('main a[href*="/products/"]')
    .evaluateAll(as => [...new Set(as.map(a => (a as HTMLAnchorElement).pathname))]);
  expect(hrefs.length, 'products in the list').toBeGreaterThan(0);
  for (const path of hrefs.slice(0, 6)) {
    await open(page, `${WEB}${path}`);
    const add = page.getByTestId('pdp-add').first();
    if (!(await add.count())) continue;
    for (const group of await page.locator('[data-option-group]').all()) {
      const free = group.locator('button[aria-pressed="false"]:not([disabled])').first();
      if (!(await group.locator('button[aria-pressed="true"]').count()) && (await free.count()))
        await free.tap();
    }
    if (await add.isEnabled()) return add;
  }
  throw new Error('no product of the first six can be bought');
}
const latinDigits = (s: string) =>
  Number(s.replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).trim());
/** "Increase the quantity", as the plain cart and the template carts call it ("زيادة كمية <product>"). */
const plusButton = (page: Page) => page.getByRole('button', { name: /^زيادة (الكمية|كمية )/ });
/** The number between the minus and the plus button of the only cart line. */
const quantity = async (page: Page) => {
  await expect(plusButton(page)).toHaveCount(1);
  return latinDigits(await plusButton(page).locator('xpath=preceding-sibling::*[1]').innerText());
};

test('add to cart twice in a row, change the cart, reach the last step of checkout', async ({
  page,
}) => {
  const add = await openBuyable(page);
  await add.tap();
  await expect(add).toBeEnabled();
  await add.tap();
  await expect(add).toBeEnabled();

  await open(page, `${WEB}/cart`);
  await expect.poll(() => quantity(page)).toBe(2);
  await plusButton(page).tap();
  await expect.poll(() => quantity(page)).toBe(3);
  await page.reload({ waitUntil: 'load' });
  await expect.poll(() => quantity(page), 'the cart after a reload').toBe(3);

  await open(page, `${WEB}/checkout`);
  await page.locator('input[autocomplete="given-name"]').fill('منى');
  await page.locator('input[autocomplete="family-name"]').fill('تجربة');
  await page.locator('input[autocomplete="tel"]').fill('01012345678');
  const email = page.locator('input[autocomplete="email"]');
  if (await email.count()) await email.first().fill(EMAIL);
  const combos = page.locator('input[role="combobox"]');
  for (let i = 0; i < (await combos.count()); i++) {
    await combos.nth(i).tap();
    await page.locator('[role="option"]').first().tap();
    await expect(combos.nth(i)).not.toHaveValue('');
  }
  await page.locator('input[autocomplete="address-line1"]').fill('12 شارع عباس العقاد');
  const building = page.getByLabel(/رقم المبنى/);
  if (await building.count()) await building.first().fill('12');
  await page.getByRole('button', { name: 'المتابعة للدفع' }).first().tap();

  const cod = page.locator('input[name="paymentMethod"][value="cod"]');
  await cod.check();
  await expect(cod).toBeChecked();
  // the last step: the button is ready and is NOT pressed
  await expect(page.getByRole('button', { name: /تأكيد الطلب/ }).last()).toBeEnabled();
});

test('two taps without a pause never lose the product or add it three times', async ({ page }) => {
  const add = await openBuyable(page);
  const box = (await add.boundingBox())!;
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.touchscreen.tap(...at);
  await page.touchscreen.tap(...at);
  await expect(add).toBeEnabled();
  await open(page, `${WEB}/cart`);
  await expect.poll(() => quantity(page)).toBeGreaterThanOrEqual(1);
  expect(await quantity(page)).toBeLessThanOrEqual(2);
});

test('a shopper signs up, then signs in and stays signed in', async ({ page }) => {
  test.skip(!DB && !process.env.CI, 'needs SAFARI_DB_URL to confirm the address without a mail');
  await open(page, `${WEB}/auth/register`);
  await page.locator('input[name="firstName"]').fill('منى');
  await page.locator('input[name="lastName"]').fill('تجربة');
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('input[name="confirmPassword"]').fill(PASSWORD);
  await page.locator('#terms').tap();
  await page.getByRole('button', { name: 'إنشاء حساب' }).tap();
  await page.waitForURL(/\/auth\/check-email/);

  // the link in the mail does this; no mail is sent here
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  const r = await db.query('update users set email_verified = true where email = $1', [EMAIL]);
  await db.end();
  expect(r.rowCount, 'the shopper was created').toBe(1);

  await open(page, `${WEB}/auth/login`);
  await page.locator('input[name="email"]').fill(EMAIL);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form button[type="submit"]').tap();
  await page.waitForURL(u => !u.pathname.includes('/auth/'));
  await open(page, `${WEB}/account`);
  await page.reload({ waitUntil: 'load' });
  await expect(page).toHaveURL(/\/account/);
  await expect(page.getByText(EMAIL).first()).toBeVisible();
});

test('the merchant sign-up form sends what was typed', async ({ page }) => {
  // the form is under test, not the account service: both calls are answered here
  const json = (data: unknown) => ({
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin': ADMIN,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'content-type, x-csrf-token, x-requested-with',
    },
    body: JSON.stringify({ success: true, data }),
  });
  await page.route(/\/auth\/merchant\/signup-token/, r => r.fulfill(json({ token: 'local' })));
  let sent: Record<string, unknown> | undefined;
  await page.route(/\/auth\/merchant\/signup$/, r => {
    if (r.request().method() === 'POST') sent = r.request().postDataJSON();
    return r.fulfill(json({}));
  });
  await open(page, `${ADMIN}/signup`);
  const refuse = page.locator('#ebda-consent button').first();
  if (await refuse.isVisible().catch(() => false)) await refuse.tap();
  await page.locator('#signup-name').fill('منى تجربة');
  await page.locator('#signup-email').fill(EMAIL);
  await page.locator('#signup-phone').fill('01012345678');
  await page.locator('#signup-password').fill(PASSWORD);
  await page.locator('#signup-legal').tap();
  await expect(page.locator('#signup-legal')).toBeChecked();
  await page.locator('form button[type="submit"]').tap();
  await expect(page.getByRole('status').filter({ hasText: EMAIL })).toBeVisible();
  expect(sent).toMatchObject({
    email: EMAIL,
    name: 'منى تجربة',
    phone: '01012345678',
    language: 'ar',
    acceptedLegal: true,
    formToken: 'local',
    company_site: '',
  });
});
