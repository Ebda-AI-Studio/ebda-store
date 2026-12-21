import { expect, test, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, ar, mailTo, person, refusedCalls, sql } from './helpers';
import receipt from './receipt.json';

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

/** The server's minimum fill time (SIGNUP_MIN_FILL_MS, default 3000 ms) counts from the form token it issued; the limit stays on here. */
const MIN_FILL_MS = 3_200;
/** The latest token the page fetched. The page may fetch it more than once (row 3676: the 400 came 2.8 s after the second fetch). */
function trackSignupToken(page: Page): () => number {
  let last = 0;
  page.on('response', r => {
    if (r.url().includes('/auth/merchant/signup-token')) last = Date.now();
  });
  return () => last;
}

async function signUp(page: Page, who: typeof owner) {
  const lastToken = trackSignupToken(page);
  await page.goto(`${ADMIN}/signup`);
  await page.locator('#signup-name').fill(who.name);
  await page.locator('#signup-email').fill(who.email);
  await page.locator('#signup-phone').fill(who.phone);
  await page.locator('#signup-password').fill(who.password);
  await page.locator('#signup-legal').check();
  // the server refuses a form sent faster than a person can fill it (3 s from its token): wait until that long after the LAST token
  await expect
    .poll(() => Date.now() - lastToken(), { timeout: 15_000, intervals: [100] })
    .toBeGreaterThan(MIN_FILL_MS);
  const sent = page.waitForResponse(
    r =>
      r.request().method() === 'POST' && /\/auth\/merchant\/signup$/.test(new URL(r.url()).pathname)
  );
  await page.locator('form button[type=submit]').click();
  const answer = await sent;
  // a refusal says why in the run log (the queue ejected a PR on a bare "400 in 4 ms")
  if (answer.status() >= 400)
    throw new Error(`sign-up answered ${answer.status()}: ${await answer.text()}`);
  await expect(page.getByRole('status').filter({ hasText: who.email })).toBeVisible();
}

async function mailedLink(what: string, address: string, since = 0): Promise<string> {
  const mail = await mailTo(what, address, since);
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
  usedLink = await mailedLink('the sign-up mail', owner.email);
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
  const link = await mailedLink('the sign-up mail', late.email);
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
  const fresh = await mailedLink('the mail with the new link', late.email, asked);
  await openLink(dead.page, fresh, late.password);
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
  // one piece for each order that stays (the cancelled one gives its piece back): a new order step needs one more here and in piecesOnHand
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

/** From any page of the shop to the product, as a person on a phone goes: the menu, the list of products, the product. */
async function openProduct(page: Page) {
  await page.getByRole('button', { name: 'القائمة', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'القائمة', exact: true })
    .or(page.getByRole('dialog', { name: 'القائمة', exact: true }))
    .getByRole('link', { name: 'المنتجات', exact: true })
    .click();
  await expect(page).toHaveURL(/\/products$/);
  await page
    .getByRole('main')
    .getByRole('link', { name: /شنطة قماش/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'شنطة قماش' })).toBeVisible();
}

test('a shopper on a phone finds the product in the new shop', async ({ browser }) => {
  shopper = (await person(browser, 'shopper', { width: 390, height: 844 })).page;
  const home = await shopper.goto(shop.origin);
  expect(home!.status()).toBe(200);
  await expect(shopper.locator('html')).toHaveAttribute('dir', 'rtl');
  await openProduct(shopper);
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

/** Adds the open product and follows the link of the confirmation, which works only once the server has the cart. */
async function toCart(page: Page) {
  await page.getByTestId('pdp-add').click();
  await page.getByRole('link', { name: 'شوف السلة', exact: true }).click();
  await expect(page).toHaveURL(/\/cart$/);
}

/** From the open cart to the filled-in address of one shopper in Cairo. */
async function toAddress(page: Page, name: string, phone: string) {
  await page
    .getByRole('link', { name: /إتمام|الدفع/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/checkout/);
  await page.locator('input[autocomplete="given-name"]').fill(name);
  await page.locator('input[autocomplete="family-name"]').fill('Test');
  await page.locator('input[autocomplete="tel"]').fill(phone);
  await page
    .locator('input[autocomplete="email"]')
    .fill(`${name.toLowerCase()}-${run}@first-shop.example`);
  await pick(page, 'المحافظة', 'القاهرة');
  await pick(page, 'المنطقة', 'المعادي');
  await page.locator('input[autocomplete="address-line1"]').fill('Test Street');
  await page.getByLabel(/رقم المبنى/).fill('12');
}

const goOnToPayment = (page: Page) => page.getByRole('button', { name: 'كمّل للدفع' }).click();

/** From the open cart to the choice of payment. */
async function toPayment(page: Page, name: string, phone: string) {
  await toAddress(page, name, phone);
  await goOnToPayment(page);
}

/** Another shopper with a phone of their own, on the page of the product. */
async function anotherShopper(browser: Browser): Promise<Page> {
  const { page } = await person(browser, 'shopper', { width: 390, height: 844 });
  await page.goto(shop.origin);
  await openProduct(page);
  return page;
}

test('the shopper orders with cash on delivery and is asked for 300 + 45', async () => {
  await toCart(shopper);
  await toPayment(shopper, 'Salma', '01212345678');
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

const orderActions = () =>
  merchant.getByRole('toolbar', { name: ar('orders.detail.actions.toolbarLabel') });

/** The order the shopper has just been thanked for, opened by the owner from the list of orders. */
async function ownerOpensOrder(number: string) {
  await merchant.goto(`${shop.admin}/orders`);
  await merchant.getByRole('link', { name: number }).first().click();
  await expect(merchant).toHaveURL(/\/orders\/[^/]+$/);
  await expect(merchant.getByRole('heading', { level: 1, name: number })).toBeVisible();
}

async function orderNumberOn(page: Page): Promise<string> {
  const number = page.getByText(/ORD-[A-Z0-9]+-[A-Z0-9]+/).first();
  await expect(number).toBeVisible();
  return /ORD-[A-Z0-9]+-[A-Z0-9]+/.exec(await number.innerText())![0];
}

/** Pieces on hand of the one product, as the owner reads them in the stock list. */
async function piecesOnHand(pieces: number) {
  await merchant.goto(`${shop.admin}/stock/inventory`);
  const row = merchant.getByRole('row').filter({ hasText: 'شنطة قماش' });
  await expect(row.getByRole('cell', { name: String(pieces), exact: true })).toBeVisible();
}

/** The open cash order, one press per status; delivered means the cash was taken. */
async function ownerTakesItToDelivered() {
  for (const status of ['confirmed', 'processing', 'shipped', 'delivered']) {
    // The action button names the move, not the status ("Mark as delivered"), so it is found by the verb.
    const step = orderActions().getByRole('button', {
      name: ar(`orders.action.${status}`),
      exact: true,
    });
    await saves(() => step.click(), /\/orders\/[^/]+\/status$/);
    await orderIs(status);
  }
  await merchant.reload();
  await orderIs('delivered');
  // exact: the Arabic word for "unpaid" contains the one for "paid"
  await expect(merchant.getByText(ar('orders.detail.paid'), { exact: true })).toBeVisible();
}

test('the owner sees the order and takes it to delivered', async () => {
  await ownerOpensOrder(await orderNumberOn(shopper));
  await expect(merchant.getByText(egp(345)).first()).toBeVisible();
  await ownerTakesItToDelivered();
});

test('an order is cancelled from a phone: its piece is for sale again and no payment is asked for', async ({
  browser,
}) => {
  await piecesOnHand(4);
  const page = await anotherShopper(browser);
  await toCart(page);
  await toPayment(page, 'Heba', '01512345678');
  await page.locator('input[name=paymentMethod][value=cod]').check();
  await page.getByRole('button', { name: /^تأكيد الطلب · 345(\.00)? / }).click();
  await expect(page).toHaveURL(/\/checkout\/success/);
  const number = await orderNumberOn(page);
  await page.context().close();
  await piecesOnHand(3);

  await merchant.setViewportSize({ width: 390, height: 844 });
  await ownerOpensOrder(number);
  await orderActions()
    .getByRole('button', { name: ar('orders.detail.actions.more') })
    .click();
  await merchant.getByRole('menuitem', { name: ar('orders.detail.actions.cancel') }).click();
  await merchant
    .getByRole('dialog')
    .getByRole('button', { name: ar('orders.detail.cancelDialog.confirmLabel'), exact: true })
    .click();
  await orderIs('cancelled');
  await merchant.reload();
  await orderIs('cancelled');
  await expect(
    button(merchant, 'orders.detail.actions.markPaid'),
    'a cancelled order offers no "Mark Paid"'
  ).toHaveCount(0);
  await merchant.setViewportSize({ width: 1164, height: 800 });
  await piecesOnHand(4);
});

test('an InstaPay order: the shopper sends the receipt, the owner confirms the transfer', async ({
  browser,
}) => {
  const page = await anotherShopper(browser);
  await toCart(page);
  await toPayment(page, 'Nour', '01098765432');
  await page.locator('input[name=paymentMethod][value=instapay]').check();
  await page.getByRole('button', { name: /345(\.00)? / }).click();
  await expect(page).toHaveURL(/\/checkout\/success/);
  const number = await orderNumberOn(page);
  const card = page.getByTestId('instapay-card');
  await expect(card).toContainText(egp(345));
  await expect(card).toContainText('first-shop-owner@instapay');
  await card.locator('#instapay-receipt-file').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: await sharp({
      create: { width: 360, height: 640, channels: 3, background: '#dddddd' },
    })
      .png()
      .toBuffer(),
  });
  // read from the picture by the fixed answer of the local stack, checked and completed by the shopper
  await expect(card.locator('#ip-amount')).toHaveValue('345.00');
  await expect(card.locator('#ip-reference')).toHaveValue(receipt.reference);
  await expect(card.getByTestId('instapay-amount-note')).toHaveCount(0);
  await card.locator('#ip-payerName').fill('Nour Test');
  await card.getByRole('button', { name: 'أرسل الإيصال' }).click();
  await expect(card.getByTestId('instapay-review-notice')).toBeVisible();

  await ownerOpensOrder(number);
  const review = merchant.getByTestId('instapay-receipt-review');
  await expect(review).toContainText(receipt.reference);
  await expect(
    review.getByRole('img', { name: ar('instapayReceipt.review.imageAlt') })
  ).toBeVisible();
  await merchant.getByTestId('confirm-instapay').click();
  await merchant
    .getByRole('dialog')
    .getByRole('button', { name: ar('orders.list.confirm.instapayLabel'), exact: true })
    .click();
  await expect(merchant.getByTestId('confirm-instapay')).toBeHidden();
  await merchant.reload();
  await expect(merchant.getByText(ar('orders.detail.paid'), { exact: true })).toBeVisible();
  await orderIs('confirmed');

  await page.reload();
  await expect(card.getByRole('heading', { name: 'التحويل اتأكد' })).toBeVisible();
  await page.context().close();
});

/** Every refused call with its path, repeated ones too. */
const outsideCalls = async () =>
  (await refusedCalls()).map(
    call => `${call.method} ${new URL(call.url).host}${new URL(call.url).pathname}`
  );
/** The invoice carries its own font (apps/api/src/lib/invoice-font.ts): it calls nobody. */
const INVOICE_CALLS: string[] = [];

test('a cash order with a coupon: 300 - 30 + 45 = 315 on shop, mail, order, invoice and in the books', async ({
  browser,
}) => {
  await merchant.goto(`${shop.admin}/coupons`);
  await button(merchant, 'coupons.actions.create').first().click();
  const form = merchant.getByRole('dialog');
  await form.getByPlaceholder(ar('coupons.form.codePlaceholder')).fill('FIRST10');
  // the required name; the optional Arabic name next to it has the same placeholder
  await form.getByPlaceholder(ar('coupons.form.namePlaceholder')).first().fill('First ten');
  await form.locator('#coupon-value').fill('10');
  await form.getByRole('button', { name: ar('coupons.actions.create'), exact: true }).click();
  await expect(merchant.getByText('FIRST10').first()).toBeVisible();

  const page = await anotherShopper(browser);
  await toCart(page);
  await toPayment(page, 'Dina', '01187654321');
  await page.locator('input[name=paymentMethod][value=cod]').check();
  await page.getByLabel('كود الخصم').fill('FIRST10');
  await page.getByRole('button', { name: 'تطبيق', exact: true }).click();
  await page.getByRole('button', { name: /^تأكيد الطلب · 315(\.00)? / }).click();
  await expect(page).toHaveURL(/\/checkout\/success/);
  const slip = page.getByRole('region', { name: 'فاتورة الطلب' });
  await expect(slip).toContainText(egp(45, 'التوصيل'));
  await expect(slip).toContainText(egp(315, 'الإجمالي'));
  const number = await orderNumberOn(page);
  await page.context().close();

  const mail = await mailTo('the order mail', `dina-${run}@first-shop.example`);
  const mailText = (mail.html ?? '').replace(/<[^>]+>/g, ' ');
  expect(mailText, 'the mail names this order').toContain(number);
  expect(mailText, 'the total in the mail').toMatch(/(?<![\d.,])315(\.00)?(?![\d.,]*\d)/);

  await ownerOpensOrder(number);
  await expect(merchant.getByText(egp(315)).first()).toBeVisible();
  await ownerTakesItToDelivered();
  expect(await outsideCalls(), 'refused outside calls before the invoice').toEqual([]);
  await merchant.goto(`${merchant.url()}/invoice`);
  const invoice = merchant.locator('main iframe').contentFrame().locator('body');
  await expect(invoice).toContainText(number);
  await expect(invoice).toContainText(egp(315));
  // before the next page: leaving the invoice would drop a call that is still on its way
  await expect
    .poll(outsideCalls, { message: 'refused outside calls of the invoice' })
    .toEqual(INVOICE_CALLS);

  await merchant.goto(`${shop.admin}/finance/journal`);
  const entry = merchant.getByRole('row').filter({ hasText: number });
  await expect(entry, 'one sale, booked once').toHaveCount(1);
  // debit and credit
  await expect(entry.getByRole('cell', { name: '315.00', exact: true })).toHaveCount(2);
});

test('the product page, the cart, the checkout and the order show the same delivery price', async ({
  browser,
}) => {
  const shown = { useInnerText: true }; // what is on the screen, not what is hidden in the page
  const page = await anotherShopper(browser);
  await expect(
    page.getByTestId('delivery-price'),
    'the product page shows the delivery price'
  ).toContainText(egp(45), shown);
  await toCart(page);
  await expect(page.getByRole('main'), 'the cart shows the delivery price').toContainText(
    egp(45, 'الشحن'),
    shown
  );
  // two answers of the server: one for the typed address, and the quote of the whole order beside the payment
  await toAddress(page, 'Laila', '01155555555');
  await expect(page.getByRole('main'), 'the address step shows the delivery price').toContainText(
    egp(45, 'الشحن'),
    shown
  );
  await goOnToPayment(page);
  await page.locator('input[name=paymentMethod][value=cod]').check();
  await expect(page.getByRole('main'), 'the payment step shows the delivery price').toContainText(
    egp(45, 'الشحن'),
    shown
  );
  await page.getByRole('button', { name: /^تأكيد الطلب · 345(\.00)? / }).click();
  await expect(page).toHaveURL(/\/checkout\/success/);
  await expect(page.getByRole('region', { name: 'فاتورة الطلب' })).toContainText(
    egp(45, 'التوصيل'),
    shown
  );
  await ownerOpensOrder(await orderNumberOn(page));
  await expect(merchant.getByRole('main'), 'the order shows the delivery price').toContainText(
    egp(45, ar('orders.detail.deliveryFee')),
    shown
  );
  await page.context().close();
});

test('a shopper opens an account in the new shop, confirms it, signs in and orders', async ({
  browser,
}) => {
  const byHand = await sql(
    'platform',
    `SELECT key FROM system_settings WHERE key = 'customer_auth_cutover.__all'`
  );
  expect(byHand, 'no platform setting written by hand makes the accounts work').toEqual([]);

  const email = `mona-${run}@first-shop.example`;
  const password = 'Sh0pper!Passw0rd-first-shop';
  const { page, context } = await person(browser, 'shopper', { width: 390, height: 844 });
  await page.goto(`${shop.origin}/auth/register`);
  await page.locator('input[name=firstName]').fill('Mona');
  await page.locator('input[name=lastName]').fill('Test');
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await page.locator('input[name=confirmPassword]').fill(password);
  await page.locator('#terms').check();
  await page.getByRole('button', { name: 'إنشاء حساب', exact: true }).click();

  await expect(page, 'a new shop accepts the sign-up of a shopper').toHaveURL(
    /\/auth\/check-email/
  );
  const mail = await mailTo("the shopper's confirmation mail", email);
  // the token rides in the #fragment, never in the query
  const link = /href="(https:\/\/[^"?#]+\/auth\/verify-email#token=[^"]+)"/.exec(
    mail.html ?? ''
  )?.[1];
  expect(link, 'the mail carries the confirmation link').toBeTruthy();
  expect(new URL(link!).origin, 'the link leads to this shop').toBe(shop.origin);
  expect(new URL(link!).search, 'no token in the query').toBe('');
  // the mail app opens a browser of its own; the language of that page is not part of this step
  const mailApp = await person(browser, 'shopper', { width: 390, height: 844 });
  await mailApp.page.goto(link!.replace(/&amp;/g, '&'));
  await mailApp.page.getByRole('link', { name: /^(الذهاب لتسجيل الدخول|Go to Login)$/ }).click();
  await expect(mailApp.page).toHaveURL(/\/auth\/login/);
  await mailApp.context.close();

  await page.goto(`${shop.origin}/auth/login`);
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page).not.toHaveURL(/\/auth\//);

  await openProduct(page);
  await toCart(page);
  await toPayment(page, 'Mona', '01287654321');
  await page.locator('input[name=paymentMethod][value=cod]').check();
  await page.getByRole('button', { name: /^تأكيد الطلب · 345(\.00)? / }).click();
  await expect(page).toHaveURL(/\/checkout\/success/);
  const number = await orderNumberOn(page);
  await page.goto(`${shop.origin}/account/orders`);
  await expect(page.getByText(`#${number}`), 'the order is in the account').toBeVisible();
  await ownerOpensOrder(number);
  await context.close();
});

test('nothing on the way called a host outside the local stack, beyond the listed calls of the invoice', async () => {
  expect(await outsideCalls(), 'refused outside calls').toEqual(INVOICE_CALLS);
});
