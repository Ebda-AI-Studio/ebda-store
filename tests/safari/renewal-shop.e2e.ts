/**
 * Row 3526: the connection drops while a shopper's sign-in is renewed. The server has renewed it and the phone never
 * hears the answer. The next page must still know the shopper. Matched by the shopper project (`shop.e2e.ts`).
 */
import { expect } from '@playwright/test';
import { mailTo } from '../first-shop-e2e/helpers';
import { address, open, PASSWORD, refuseCookies, SHOP, test } from './phone';

// a request a service worker sends is out of reach of page.route
test.use({ serviceWorkers: 'block' });

test('a renewal whose answer is lost does not sign the shopper out', async ({ page, context }) => {
  const email = address('renewal');
  const since = Date.now();
  await open(page, `${SHOP.origin}/auth/register`);
  await refuseCookies(page);
  await page.locator('input[name=firstName]').fill('منى');
  await page.locator('input[name=lastName]').fill('تجربة');
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(PASSWORD);
  await page.locator('input[name=confirmPassword]').fill(PASSWORD);
  await page.locator('#terms').tap();
  await page.getByRole('button', { name: 'إنشاء حساب', exact: true }).tap();
  await expect(page).toHaveURL(/\/auth\/check-email/);
  const { html = '' } = await mailTo('the verify-email mail', email, since);
  const link = /href="(https:\/\/[^"]+\/auth\/verify-email[?#][^"]+)"/.exec(html)?.[1];
  expect(link, 'the mail carries the link').toBeTruthy();
  await page.goto(link!.replace(/&amp;/g, '&'));
  await page.getByRole('link', { name: /^(الذهاب لتسجيل الدخول|Go to Login)$/ }).tap();
  await expect(page).toHaveURL(/\/auth\/login/);
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).tap();
  await expect(page).not.toHaveURL(/\/auth\//);
  await open(page, `${SHOP.origin}/account`);
  await expect(page.getByText(email).first()).toBeVisible();

  // The server renews, then the answer is cut: the browser keeps the cookies it had before.
  let cut = false;
  await page.route('**/auth/refresh', async route => {
    if (cut) return route.continue();
    const before = await context.cookies();
    const answered = await route.fetch();
    expect(answered.status(), 'the server renewed').toBe(200);
    await context.clearCookies();
    await context.addCookies(before);
    cut = true;
    await route.abort('connectionreset');
  });
  // the short-lived cookie has run out, so the next page has to renew
  await context.clearCookies({ name: 'token' });
  await page.goto(`${SHOP.origin}/account`);
  await expect.poll(() => cut, 'the page renewed').toBe(true);
  // not a loader for ever: the account, or the sign-in form
  await expect(
    page.getByText(email).or(page.locator('input[name=password]')).first()
  ).toBeVisible();

  // Within the server's 30 s for a retry. Later than that the old key counts as stolen, by design.
  await open(page, `${SHOP.origin}/account`);
  await expect(page.getByText(email).first()).toBeVisible();
  await expect(page).toHaveURL(/\/account/);
});
