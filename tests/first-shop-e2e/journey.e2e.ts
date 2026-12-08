import { expect, test, type Page } from '@playwright/test';
import { ADMIN, ar, mailTo, person } from './helpers';

/** One new shop, walked in order by one merchant and one shopper. A step needs the one before it, so the file is serial. */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const owner = {
  name: 'Mariam Test',
  email: `owner-${run}@first-shop.example`,
  phone: '01012345678',
  password: 'Str0ng!Passw0rd-first-shop',
};
let merchant: Page;

test.beforeAll(async ({ browser }) => {
  merchant = (await person(browser, 'merchant', { width: 1164, height: 800 })).page;
});
test.afterAll(async () => {
  await merchant?.context().close();
});

const button = (page: Page, key: string) =>
  page.getByRole('button', { name: ar(key), exact: true });

test('the built pages answer: the sign-up page with its scripts, and an unknown shop as not found', async () => {
  const broken: string[] = [];
  merchant.on('response', r => {
    if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/_next/static/'))
      broken.push(`${r.status()} ${r.url()}`);
  });
  const unknown = await merchant.goto('https://no-such-first-shop.ebda.app/');
  expect(unknown!.status(), 'the production entry of the shop pages').toBe(404);
  const signup = await merchant.goto(`${ADMIN}/signup`, { waitUntil: 'load' });
  expect(signup!.status()).toBe(200);
  expect(broken, 'static files of the pages').toEqual([]);
});

test('a new person signs up and is told to look in the mailbox', async () => {
  await merchant.goto(`${ADMIN}/signup`);
  await merchant.locator('#signup-name').fill(owner.name);
  await merchant.locator('#signup-email').fill(owner.email);
  await merchant.locator('#signup-phone').fill(owner.phone);
  await merchant.locator('#signup-password').fill(owner.password);
  await merchant.locator('#signup-legal').check();
  // the server refuses a form sent faster than a person can fill it (3 s); the limit stays on here
  await merchant.waitForTimeout(3_200);
  await merchant.locator('form button[type=submit]').click();
  await expect(merchant.getByRole('status').filter({ hasText: owner.email })).toBeVisible();
});

test('the mailed link and the chosen password confirm the address', async () => {
  const mail = await mailTo(owner.email);
  const link = /href="(https:\/\/store\.ebda\.app\/verify-email[^"]+)"/.exec(mail.html ?? '')?.[1];
  expect(link, 'the mail carries the confirmation link').toBeTruthy();
  await merchant.goto(link!.replace(/&amp;/g, '&'));
  await merchant.locator('#verify-password').fill(owner.password);
  await button(merchant, 'onboarding.verify.verifyButton').click();
  await button(merchant, 'onboarding.verify.continue').click();
  await expect(merchant).toHaveURL(/\/login/);
});

test('the first sign-in leads to opening the shop', async () => {
  await merchant.locator('#email').fill(owner.email);
  await merchant.locator('#password').fill(owner.password);
  await merchant.locator('form button[type=submit]').click();
  await expect(merchant).toHaveURL(/\/onboarding/);
  await expect(merchant.locator('#store-name')).toBeVisible();
});

const shop = {
  name: 'Dokkan Mariam',
  slug: `first-shop-${run}`,
  origin: `https://first-shop-${run}.ebda.app`,
};

test('the shop gets a name, an address, a look, a first product and two ways to be paid, and opens', async () => {
  const next = button(merchant, 'onboarding.flow.next');
  await merchant.locator('#store-name').fill(shop.name);
  await merchant.locator('#store-slug').fill(shop.slug);
  await expect(merchant.getByText(ar('onboarding.flow.store.available'))).toBeVisible();
  await next.click();

  await expect(merchant.getByText(ar('onboarding.flow.template.title')).first()).toBeVisible();
  await next.click();

  await merchant.locator('#product-name').fill('شنطة قماش');
  await merchant.locator('#product-price').fill('300');
  await merchant.locator('#product-stock').fill('5');
  await button(merchant, 'onboarding.flow.product.add').click();
  await expect(merchant.getByText('شنطة قماش').first()).toBeVisible();
  await next.click();

  await merchant.getByRole('switch', { name: ar('onboarding.flow.payment.cod') }).setChecked(true);
  await merchant
    .getByRole('switch', { name: ar('onboarding.flow.payment.instapay') })
    .setChecked(true);
  await merchant
    .getByLabel(ar('onboarding.flow.payment.handleLabel'))
    .fill('first-shop-owner@instapay');
  await merchant.getByLabel(ar('onboarding.flow.payment.accountNameLabel')).fill(owner.name);
  await next.click();

  await expect(merchant.getByText(ar('onboarding.flow.plan.title')).first()).toBeVisible();
  // how the OWNER will pay Ebda Store after the trial; the step does not go on without it
  await button(merchant, 'onboarding.flow.billing.instapayCta').click();
  await next.click();

  await button(merchant, 'onboarding.flow.live.publish').click();
  await expect(merchant.getByText(ar('onboarding.flow.live.doneTitle'))).toBeVisible();
});
