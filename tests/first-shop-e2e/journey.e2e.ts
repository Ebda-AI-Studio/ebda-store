import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, ar, mailTo, person, refusedCalls, sql } from './helpers';

/** One new shop, walked in order by one merchant and one shopper. A step needs the one before it, so the file is serial. */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const owner = {
  name: 'Mariam Test',
  email: `owner-${run}@first-shop.example`,
  phone: '01012345678',
  password: 'Str0ng!Passw0rd-first-shop',
};
const shop = {
  name: 'Dokkan Mariam',
  slug: `first-shop-${run}`,
  origin: `https://first-shop-${run}.myebda.com`,
  admin: '',
};
let merchant: Page;
let shopper: Page;
let usedLink = '';

test.beforeAll(async ({ browser }) => {
  merchant = (await person(browser, 'merchant', { width: 1164, height: 800 })).page;
});
test.afterAll(async () => {
  await merchant?.context().close();
  await shopper?.context().close();
});

const button = (page: Page, key: string) =>
  page.getByRole('button', { name: ar(key), exact: true });

async function signUp(page: Page, who: typeof owner) {
  await page.goto(`${ADMIN}/signup`);
  await page.locator('#signup-name').fill(who.name);
  await page.locator('#signup-email').fill(who.email);
  await page.locator('#signup-phone').fill(who.phone);
  await page.locator('#signup-password').fill(who.password);
  await page.locator('#signup-legal').check();
  // the server refuses a form sent faster than a person can fill it (3 s); the limit stays on here
  await page.waitForTimeout(3_200);
  await page.locator('form button[type=submit]').click();
  await expect(page.getByRole('status').filter({ hasText: who.email })).toBeVisible();
}

async function mailedLink(address: string, since = 0): Promise<string> {
  const mail = await mailTo(address, since);
  const link = /href="(https:\/\/store\.ebda\.app\/verify-email[^"]+)"/.exec(mail.html ?? '')?.[1];
  expect(link, 'the mail carries the confirmation link').toBeTruthy();
  return link!.replace(/&amp;/g, '&');
}

async function openLink(page: Page, link: string, password: string) {
  await page.goto(link);
  await page.locator('#verify-password').fill(password);
  await button(page, 'onboarding.verify.verifyButton').click();
}

/** A person in a fresh browser opens a link that no longer works, with the RIGHT password: the page must offer a new link. */
async function openDeadLink(browser: Browser, link: string, password: string, what: string) {
  const { page, context } = await person(browser, 'merchant', { width: 390, height: 844 });
  await openLink(page, link, password);
  const newLink = button(page, 'onboarding.verify.resend');
  await expect(newLink, `${what} offers a new link`).toBeVisible();
  return { page, context, newLink };
}

test('the built pages answer: the sign-up page with its scripts, and an unknown shop as not found', async () => {
  const broken: string[] = [];
  merchant.on('response', r => {
    if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/_next/static/'))
      broken.push(`${r.status()} ${r.url()}`);
  });
  const unknown = await merchant.goto('https://no-such-first-shop.myebda.com/');
  expect(unknown!.status(), 'the production entry of the shop pages').toBe(404);
  // the rendered page for an unknown shop, not the bare text for a host that is no shop address at all
  expect(unknown!.headers()['content-type']).toContain('text/html');
  const signup = await merchant.goto(`${ADMIN}/signup`, { waitUntil: 'load' });
  expect(signup!.status()).toBe(200);
  expect(broken, 'static files of the pages').toEqual([]);
});

test('a new person signs up and is told to look in the mailbox', async () => {
  await signUp(merchant, owner);
});

test('the mailed link and the chosen password confirm the address', async () => {
  usedLink = await mailedLink(owner.email);
  await openLink(merchant, usedLink, owner.password);
  await button(merchant, 'onboarding.verify.continue').click();
  await expect(merchant).toHaveURL(/\/login/);
});

test('the same link opened a second time offers a new link and the way to sign in', async ({
  browser,
}) => {
  const { page, context } = await openDeadLink(browser, usedLink, owner.password, 'a used link');
  await page.getByRole('link', { name: ar('onboarding.verify.alreadyConfirmed') }).click();
  await expect(page).toHaveURL(/\/login/);
  await context.close();
});

test('a link opened too late offers a new link, and the new one works', async ({ browser }) => {
  const late = { ...owner, email: `late-${run}@first-shop.example`, phone: '01112345678' };
  const { page, context } = await person(browser, 'merchant', { width: 390, height: 844 });
  await signUp(page, late);
  const link = await mailedLink(late.email);
  // workerd's clock cannot be moved, so the stored end of the link's life is: one second ago
  const aged = await sql<{ id: string }>(
    'accounts',
    `UPDATE verification_tokens SET expires_at = ?1
     WHERE type = 'email' AND used_at IS NULL AND user_id = (SELECT id FROM users WHERE email = ?2) RETURNING id`,
    [new Date(Date.now() - 1_000).toISOString(), late.email]
  );
  expect(aged, 'exactly one live link was aged').toHaveLength(1);
  await context.close();
  const dead = await openDeadLink(browser, link, late.password, 'a late link');
  const asked = Date.now();
  await dead.newLink.click();
  await openLink(dead.page, await mailedLink(late.email, asked), late.password);
  await expect(button(dead.page, 'onboarding.verify.continue')).toBeVisible();
  await dead.context.close();
});

test('the first sign-in leads to opening the shop', async () => {
  await merchant.locator('#email').fill(owner.email);
  await merchant.locator('#password').fill(owner.password);
  await merchant.locator('form button[type=submit]').click();
  await expect(merchant).toHaveURL(/\/onboarding/);
  await expect(merchant.locator('#store-name')).toBeVisible();
});

test('the shop gets a name, an address, a look, a first product, two ways to be paid and a delivery price, and opens', async () => {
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
  const delivery = merchant.getByTestId('delivery-question');
  await delivery
    .getByText(ar('onboarding.flow.payment.delivery.onePrice'), { exact: true })
    .click();
  await delivery.getByLabel(ar('onboarding.flow.payment.delivery.amountLabel')).fill('45');
  await next.click();

  await expect(merchant.getByText(ar('onboarding.flow.plan.title')).first()).toBeVisible();
  // how the OWNER will pay Ebda Store after the trial; the step does not go on without it
  await button(merchant, 'onboarding.flow.billing.instapayCta').click();
  await next.click();

  await button(merchant, 'onboarding.flow.live.publish').click();
  await expect(merchant.getByText(ar('onboarding.flow.live.doneTitle'))).toBeVisible();
  await expect(merchant.getByText(new URL(shop.origin).host)).toBeVisible();
  await merchant.getByRole('link', { name: ar('onboarding.flow.live.dashboard') }).click();
  await expect(merchant).toHaveURL(/\/stores\/[^/]+$/);
  shop.admin = merchant.url();

  // a new page load: what the server kept of the InstaPay answer, cash is proved by the order
  await merchant.goto(`${shop.admin}/payment-settings`);
  const instapay = /^(إنستا ?باي|InstaPay)$/i;
  await expect(
    merchant.getByTestId('payment-active-strip').getByRole('switch', { name: instapay }),
    'InstaPay is on in the settings'
  ).toBeChecked();
  const configure = button(merchant, 'paymentSettings.configure');
  await merchant
    .locator('div')
    .filter({ has: merchant.getByRole('heading', { level: 3, name: instapay }) })
    .filter({ has: configure })
    .last()
    .getByRole('button', { name: ar('paymentSettings.configure'), exact: true })
    .click();
  await expect(
    merchant.getByPlaceholder(ar('paymentSettings.instapay.handlePlaceholder'), { exact: true })
  ).toHaveValue('first-shop-owner@instapay');
});

/** Presses a button that saves, and waits for the server's yes: the button changes its text at once, before anything is kept. */
async function saves(press: () => Promise<void>, path: RegExp) {
  const [answer] = await Promise.all([
    merchant.waitForResponse(
      r => r.request().method() === 'PUT' && path.test(new URL(r.url()).pathname)
    ),
    press(),
  ]);
  expect(answer.ok(), `the server kept it (${answer.status()})`).toBe(true);
}

test('the delivery price answered in the setup is in the settings', async () => {
  await merchant.goto(`${shop.admin}/shipping`); // a new page load: what the server kept
  await merchant.getByRole('button', { name: /^القاهرة/ }).click();
  await expect(
    merchant.getByLabel(`${ar('shipping.areaRates.feeLabel')} – المعادي`, { exact: true })
  ).toHaveValue(/^45(\.00)?$/);
});

test('a shopper on a phone finds the product in the new shop', async ({ browser }) => {
  shopper = (await person(browser, 'shopper', { width: 390, height: 844 })).page;
  const home = await shopper.goto(shop.origin);
  expect(home!.status()).toBe(200);
  await expect(shopper.locator('html')).toHaveAttribute('dir', 'rtl');
  await shopper.goto(`${shop.origin}/products`);
  await shopper
    .getByRole('link', { name: /شنطة قماش/ })
    .first()
    .click();
  await expect(shopper.getByRole('heading', { level: 1, name: 'شنطة قماش' })).toBeVisible();
});

/** Exactly this amount in pounds, right after `label` if given; between the parts only spaces and invisible direction marks. */
function egp(amount: number, label = ''): RegExp {
  const gap = '[\\s\\u200e\\u200f\\u061c\\u2066-\\u2069]*';
  return new RegExp(`${label}${gap}(?<![\\d.,])${amount}(\\.00)?${gap}ج\\.م`);
}

async function pick(page: Page, placeholder: string, query: string) {
  const input = page.getByPlaceholder(placeholder);
  await input.click();
  await input.fill(query);
  await page.getByRole('option').first().click();
}

test('the shopper orders with cash on delivery and is asked for 300 + 45', async () => {
  await shopper.getByTestId('pdp-add').click();
  await shopper.goto(`${shop.origin}/cart`);
  await shopper
    .getByRole('link', { name: /إتمام|الدفع/ })
    .first()
    .click();
  await expect(shopper).toHaveURL(/\/checkout/);
  await shopper.locator('input[autocomplete="given-name"]').fill('Salma');
  await shopper.locator('input[autocomplete="family-name"]').fill('Test');
  await shopper.locator('input[autocomplete="tel"]').fill('01212345678');
  await shopper.locator('input[autocomplete="email"]').fill(`shopper-${run}@first-shop.example`);
  await pick(shopper, 'المحافظة', 'القاهرة');
  await pick(shopper, 'المنطقة', 'المعادي');
  await shopper.locator('input[autocomplete="address-line1"]').fill('Test Street');
  await shopper.getByLabel(/رقم المبنى/).fill('12');
  await shopper.getByRole('button', { name: 'المتابعة للدفع' }).click();
  await expect(
    shopper.locator('input[name=paymentMethod][value=instapay]'),
    'the checkout offers InstaPay too'
  ).toBeVisible();
  await shopper.locator('input[name=paymentMethod][value=cod]').check();
  await shopper.getByRole('button', { name: /^تأكيد الطلب · 345(\.00)? / }).click();
  await expect(shopper).toHaveURL(/\/checkout\/success/);
  const slip = shopper.getByRole('region', { name: 'فاتورة الطلب' });
  await expect(slip.getByRole('status')).toContainText('الدفع عند الاستلام');
  await expect(slip).toContainText(egp(45, 'التوصيل'));
  await expect(slip).toContainText(egp(345, 'الإجمالي'));
});

/** The badge of the open order. The button for the next status carries the same words, so plain text proves nothing. */
const orderIs = (status: string) =>
  expect(
    merchant
      .locator('[data-status-tone]')
      .filter({ hasText: new RegExp(`^\\s*${ar(`orders.status.${status}`)}\\s*$`) }),
    `the order is ${status}`
  ).toBeVisible();

test('the owner sees the order and takes it to delivered', async () => {
  await merchant.goto(`${shop.admin}/orders`);
  await merchant.getByRole('link', { name: /ORD-/ }).first().click();
  await expect(merchant).toHaveURL(/\/orders\/[^/]+$/);
  await expect(merchant.getByText(egp(345)).first()).toBeVisible();
  const actions = merchant.getByRole('toolbar', { name: ar('orders.detail.actions.toolbarLabel') });
  for (const status of ['confirmed', 'processing', 'shipped', 'delivered']) {
    const step = actions.getByRole('button', { name: ar(`orders.status.${status}`), exact: true });
    await saves(() => step.click(), /\/orders\/[^/]+\/status$/);
    await orderIs(status);
  }
  await merchant.reload();
  await orderIs('delivered');
  // exact: the Arabic word for "unpaid" contains the one for "paid"
  await expect(merchant.getByText(ar('orders.detail.paid'), { exact: true })).toBeVisible();
});

test('nothing on the way called a host outside the local stack', async () => {
  const hosts = new Set(
    (await refusedCalls()).map(call => `${call.method} ${new URL(call.url).host}`)
  );
  expect([...hosts].sort(), 'refused outside calls').toEqual([]);
});
