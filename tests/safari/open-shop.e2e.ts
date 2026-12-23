/** A merchant with an iPhone signs up and opens the shop that shop.e2e.ts then buys in. */
import { expect } from '@playwright/test';
import { ADMIN, ar, mailTo } from '../first-shop-e2e/helpers';
import {
  address,
  COUPON,
  DELIVERY,
  installNotice,
  open,
  PASSWORD,
  PRODUCTS,
  refuseCookies,
  SHOP,
  test,
  VARIANT_PRODUCT,
} from './phone';

test('a merchant signs up, confirms the address and opens a shop', async ({ page }) => {
  const email = address('owner');
  const press = (key: string) => page.getByRole('button', { name: ar(key), exact: true }).tap();

  await test.step('sign-up form', async () => {
    await open(page, `${ADMIN}/signup`);
    await refuseCookies(page);
    await page.locator('#signup-name').fill('منى تجربة');
    await page.locator('#signup-email').fill(email);
    await page.locator('#signup-phone').fill('01012345678');
    await page.locator('#signup-password').fill(PASSWORD);
    await page.locator('#signup-legal').tap();
    await expect(page.locator('#signup-legal')).toBeChecked();
    // the server refuses a form sent faster than a person can fill it (3 s)
    await page.waitForTimeout(3_200);
    await page.locator('form button[type=submit]').tap();
    await expect(page.getByRole('status').filter({ hasText: email })).toBeVisible();
  });

  await test.step('mailed link and first sign-in', async () => {
    const { html = '' } = await mailTo('the address confirmation mail', email);
    const link = /href="(https:\/\/store\.ebda\.app\/verify-email[^"]+)"/.exec(html)?.[1];
    expect(link, 'the mail carries the confirmation link').toBeTruthy();
    await page.goto(link!.replace(/&amp;/g, '&'));
    await page.locator('#verify-password').fill(PASSWORD);
    await press('onboarding.verify.verifyButton');
    await press('onboarding.verify.continue');
    await expect(page).toHaveURL(/\/login/);
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(PASSWORD);
    await page.locator('form button[type=submit]').tap();
    await expect(page).toHaveURL(/\/onboarding/);
  });

  await test.step('the shop, its products, cash, InstaPay and a delivery price', async () => {
    await page.locator('#store-name').fill(SHOP.name);
    await page.locator('#store-slug').fill(SHOP.slug);
    // the server's answer is on the page, so the page works and has shown what it shows by itself
    await expect(page.getByText(ar('onboarding.flow.store.available'))).toBeVisible();
    await expect(installNotice(page), 'the install notice in the shop setup').toHaveCount(0, {
      timeout: 2_000,
    });
    await press('onboarding.flow.next');
    await expect(page.getByText(ar('onboarding.flow.template.title')).first()).toBeVisible();
    await press('onboarding.flow.next');
    for (const p of [...PRODUCTS, VARIANT_PRODUCT]) {
      await page.locator('#product-name').fill(p.name);
      await page.locator('#product-price').fill(String(p.price));
      await page.locator('#product-stock').fill('9');
      await press('onboarding.flow.product.add');
      await expect(page.getByText(p.name).first()).toBeVisible();
      await expect(page.locator('#product-name')).toHaveValue('');
    }
    await press('onboarding.flow.next');
    for (const way of ['cod', 'instapay'])
      await page
        .getByRole('switch', { name: ar(`onboarding.flow.payment.${way}`) })
        .setChecked(true);
    await page.getByLabel(ar('onboarding.flow.payment.handleLabel')).fill(SHOP.handle);
    await page.getByLabel(ar('onboarding.flow.payment.accountNameLabel')).fill('Mona Test');
    const delivery = page.getByTestId('delivery-question');
    await delivery
      .getByText(ar('onboarding.flow.payment.delivery.onePrice'), { exact: true })
      .tap();
    await delivery
      .getByLabel(ar('onboarding.flow.payment.delivery.amountLabel'))
      .fill(String(DELIVERY));
    await press('onboarding.flow.next');
    await expect(page.getByText(ar('onboarding.flow.plan.title')).first()).toBeVisible();
    await press('onboarding.flow.billing.instapayCta');
    await press('onboarding.flow.next');
    await press('onboarding.flow.live.publish');
    await expect(page.getByText(ar('onboarding.flow.live.doneTitle'))).toBeVisible();
  });

  const dashboard = page.getByRole('link', { name: ar('onboarding.flow.live.dashboard') });
  const dashboardPath = await dashboard.getAttribute('href');
  expect(dashboardPath).toMatch(/^\/stores\/[^/]+$/);
  const storeAdmin = new URL(dashboardPath!, ADMIN).href;

  await test.step('the shirt gets two sizes with different prices', async () => {
    await page.goto(`${storeAdmin}/products`);
    await page
      .getByText(VARIANT_PRODUCT.name, { exact: true })
      .locator('xpath=ancestor::*[self::div or self::tr][.//a[contains(@href,"/edit")]][1]')
      .getByRole('link', { name: ar('products.list.actions.edit'), exact: true })
      .tap();
    await expect(page).toHaveURL(/\/products\/[^/]+\/edit/);
    await page.goto(page.url().replace(/\/edit(?:\?.*)?$/, '/variants'));
    const field = (key: string) =>
      page.getByLabel(ar(`products.variants.simpleForm.${key}`), { exact: true });
    await expect(field('colName')).toHaveCount(2);
    for (const [index, size] of VARIANT_PRODUCT.sizes.entries()) {
      await field('colName').nth(index).fill(size.name);
      await field('colNameAr').nth(index).fill(size.nameAr);
      await field('colPrice').nth(index).fill(String(size.price));
      await field('colStock').nth(index).fill('4');
    }
    await press('products.variants.simpleForm.save');
    await expect(page.getByText(ar('products.variants.simpleForm.savedTitle'))).toBeVisible();
  });

  await test.step('a coupon takes ten percent off the products', async () => {
    await page.goto(`${storeAdmin}/coupons`);
    await page
      .getByRole('button', { name: ar('coupons.actions.create'), exact: true })
      .first()
      .tap();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder(ar('coupons.form.codePlaceholder')).fill(COUPON.code);
    await dialog.getByPlaceholder(ar('coupons.form.namePlaceholder')).first().fill('خصم تجربة');
    await dialog.locator('#coupon-value').fill(String(COUPON.percent));
    await dialog.getByRole('button', { name: ar('coupons.actions.create'), exact: true }).tap();
    await expect(page.getByText(COUPON.code, { exact: true }).first()).toBeVisible();
  });
});
