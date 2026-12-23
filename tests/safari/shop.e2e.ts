/**
 * A shopper with an iPhone in the shop of open-shop.e2e.ts: cart, cash order, InstaPay order, account. Every step is a tap or typed text.
 * The tests do not need each other, so one red step does not hide the rest.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { mailTo } from '../first-shop-e2e/helpers';
import {
  address,
  COUPON,
  DELIVERY,
  fits,
  open,
  PASSWORD,
  PRODUCTS,
  refuseCookies,
  SHOP,
  test,
  VARIANT_PRODUCT,
} from './phone';

const [BAG, WALLET, MEDAL] = PRODUCTS;

// Safari on an iPhone keeps no cookie of another site, Playwright's WebKit may: a shop that needs one works here and fails there.
test.afterEach(async ({ context }) => {
  const foreign = (await context.cookies())
    .filter(c => !new URL(SHOP.origin).host.endsWith(c.domain.replace(/^\./, '')))
    .map(c => `${c.name} of ${c.domain}`);
  expect(foreign, 'cookies of another site than the shop').toEqual([]);
});

/** Exactly this amount in pounds, after `label` if given; between the parts only spaces and invisible direction marks. */
function egp(amount: number, label = ''): RegExp {
  const gap = '[\\s\\u200e\\u200f\\u061c\\u2066-\\u2069]*';
  return new RegExp(`${label}${gap}(?<![\\d.,])${amount}(\\.00)?${gap}ج\\.م`);
}
/** The innermost box that holds this product's name and this control. */
const boxOf = (page: Page, name: string, control: Locator) =>
  page
    .getByRole('main')
    .locator('article, li, tr, div')
    .filter({ hasText: name })
    .filter({ has: control })
    .last();

const PLUS = /^زيادة (الكمية|كمية )/;
const REMOVE = /^إزالة /;
const plus = (page: Page, name: string) =>
  boxOf(page, name, page.getByRole('button', { name: PLUS })).getByRole('button', { name: PLUS });
/** The number next to the plus button of this product's line. */
const amount = async (page: Page, name: string) =>
  Number(
    (await plus(page, name).locator('xpath=preceding-sibling::*[1]').innerText())
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .trim()
  );
const lines = (page: Page) => page.getByRole('main').getByRole('button', { name: PLUS });

async function openProduct(page: Page, name: string) {
  await open(page, `${SHOP.origin}/products`);
  await page
    .getByRole('main')
    .getByRole('link', { name: new RegExp(name) })
    .first()
    .tap();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await fits(page);
}
async function addAndOpenCart(page: Page) {
  await page.getByTestId('pdp-add').tap();
  await page.getByRole('link', { name: 'شوف السلة', exact: true }).tap();
  await expect(page).toHaveURL(/\/cart$/);
}

async function pick(page: Page, placeholder: string, query: string) {
  const input = page.getByPlaceholder(placeholder);
  await input.tap();
  await input.fill(query);
  await page.getByRole('option').first().tap();
  await expect(input).not.toHaveValue('');
}
/** From the open cart to the choice of payment. */
async function toPayment(page: Page, who: string, phone: string) {
  await page
    .getByRole('link', { name: /إتمام|الدفع/ })
    .first()
    .tap();
  await expect(page).toHaveURL(/\/checkout/);
  await page.locator('input[autocomplete="given-name"]').fill('منى');
  await page.locator('input[autocomplete="family-name"]').fill('تجربة');
  await page.locator('input[autocomplete="tel"]').fill(phone);
  await page.locator('input[autocomplete="email"]').fill(address(who));
  await pick(page, 'المحافظة', 'القاهرة');
  await pick(page, 'المنطقة', 'المعادي');
  await page.locator('input[autocomplete="address-line1"]').fill('12 شارع التجربة');
  await page.getByLabel(/رقم المبنى/).fill('12');
  await fits(page);
  await page.getByRole('button', { name: 'كمّل للدفع' }).tap();
}

// The product list of this shop's look has no add button, so every product is added on its own page.
test('cart: three products, another amount, one removed, kept after a reload', async ({ page }) => {
  await open(page, SHOP.origin);
  await refuseCookies(page);
  for (const p of PRODUCTS) {
    await openProduct(page, p.name);
    await page.getByTestId('pdp-add').tap();
    await expect(page.getByRole('link', { name: 'شوف السلة', exact: true })).toBeVisible();
  }
  await open(page, `${SHOP.origin}/cart`);
  await expect(lines(page), 'all three products are in the cart').toHaveCount(3);
  for (const p of PRODUCTS) expect(await amount(page, p.name), p.name).toBe(1);

  await plus(page, WALLET.name).tap();
  await expect.poll(() => amount(page, WALLET.name)).toBe(2);
  await boxOf(page, MEDAL.name, page.getByRole('button', { name: REMOVE }))
    .getByRole('button', { name: REMOVE })
    .tap();
  await expect(lines(page)).toHaveCount(2);
  await page.waitForTimeout(1_500);
  await page.reload({ waitUntil: 'load' });
  await expect(lines(page), 'the cart after a reload').toHaveCount(2);
  expect(await amount(page, BAG.name)).toBe(1);
  expect(await amount(page, WALLET.name)).toBe(2);
  await expect(page.getByRole('main')).toContainText(egp(BAG.price + 2 * WALLET.price));
});

test('two taps on the same button without a pause add the product once or twice', async ({
  page,
}) => {
  await open(page, SHOP.origin);
  await refuseCookies(page);
  await openProduct(page, BAG.name);
  // the place is read first, so that nothing waits between the two taps; it must be the button that lies there, on the screen
  const at = await page.getByTestId('pdp-add').evaluate(button => {
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = button.getBoundingClientRect();
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
  });
  expect(at.hit, 'the taps land on the add button').toBe(true);
  for (let i = 0; i < 2; i++) await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(1_500);
  await open(page, `${SHOP.origin}/cart`);
  await expect(lines(page)).toHaveCount(1);
  expect([1, 2]).toContain(await amount(page, BAG.name));
});

test('the cart keeps the chosen size and its own price', async ({ page }: { page: Page }) => {
  const [small, large] = VARIANT_PRODUCT.sizes;
  await open(page, SHOP.origin);
  await refuseCookies(page);
  await openProduct(page, VARIANT_PRODUCT.name);
  const choice = (name: string) => page.getByRole('button', { name, exact: true });
  await choice(small.nameAr).tap();
  await expect(choice(small.nameAr)).toHaveAttribute('aria-pressed', 'true');
  await choice(large.nameAr).tap();
  await expect(choice(large.nameAr)).toHaveAttribute('aria-pressed', 'true');
  await addAndOpenCart(page);

  await expect(lines(page)).toHaveCount(1);
  const line = boxOf(page, VARIANT_PRODUCT.name, page.getByRole('button', { name: PLUS }));
  await expect(line).toContainText(large.nameAr);
  await expect(line).not.toContainText(small.nameAr);
  // the looks' own carts carry no price label: the line shows its total, and at one piece no other amount
  await expect(line).toContainText(egp(large.price));
  await expect(line).not.toContainText(egp(small.price));
  expect(await amount(page, VARIANT_PRODUCT.name)).toBe(1);
  await fits(page);
});

test('checkout refuses an unknown code, applies a coupon and restores the total on removal', async ({
  page,
}: {
  page: Page;
}) => {
  await open(page, SHOP.origin);
  await refuseCookies(page);
  await openProduct(page, BAG.name);
  await addAndOpenCart(page);
  await toPayment(page, 'coupon', '01187654321');
  await page.locator('input[name=paymentMethod][value=cod]').check();

  const summary = page.locator('[data-part="order-summary"]');
  const field = summary.getByLabel('كود الخصم');
  const full = BAG.price + DELIVERY;
  const discounted = full - (BAG.price * COUPON.percent) / 100;
  const totalIs = async (total: number) => {
    await expect(summary).toContainText(egp(total, 'الإجمالي'));
    await expect(
      page.getByRole('button', { name: new RegExp(`^تأكيد الطلب · ${total}(\\.00)? `) })
    ).toBeEnabled();
  };
  const apply = async (code: string) => {
    await field.fill(code);
    await summary.getByRole('button', { name: 'تطبيق', exact: true }).tap();
  };

  /** Prints whether the page is wider than the screen, where it stands and what sticks out. Returns the pixels too wide. */
  const widths = async (when: string) => {
    const seen = await page.evaluate(() => {
      const clientWidth = document.documentElement.clientWidth;
      const wide = [...document.body.querySelectorAll('*')]
        .map(e => ({ e, r: e.getBoundingClientRect() }))
        .filter(
          ({ r }) => r.width > 0 && (r.left + scrollX < -1 || r.right + scrollX > clientWidth + 1)
        )
        .slice(0, 8)
        .map(({ e, r }) => ({
          el: e.tagName.toLowerCase(),
          class: (e.getAttribute('class') ?? '').slice(0, 80),
          left: Math.round(r.left),
          right: Math.round(r.right),
          width: Math.round(r.width),
        }));
      return {
        scrollX,
        offsetLeft: window.visualViewport?.offsetLeft,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth,
        wide,
      };
    });
    console.log(`checkout width, ${when}: ${JSON.stringify(seen)}`);
    return seen.scrollWidth - seen.clientWidth;
  };

  await widths('payment step');
  await totalIs(full);
  await apply('SAFARI-NOT-A-COUPON');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(summary.getByRole('alert')).toBeVisible();
  await totalIs(full);

  await apply(COUPON.code);
  const applied = summary.locator('[data-zone="cta"]').filter({ hasText: COUPON.code });
  await expect(applied).toBeVisible();
  await expect(summary.getByRole('alert')).toBeHidden();
  await totalIs(discounted);
  // soft: the test fails, and still goes on to the removal
  expect.soft(await widths('coupon applied'), 'checkout is wider than the screen').toBeLessThan(2);

  // The applied coupon's X has no accessible name yet. Scope the tap to its badge.
  const remove = applied.getByRole('button');
  // A real touch at the X's centre, as a finger would. locator.tap() timed out here, saying the badge took it, although the X was on top at
  // its centre. The page is scrolled only if that point is off the screen, and the log says where the touch arrived.
  const at = await remove.evaluate(button => {
    const touched: object[] = [];
    Object.assign(window, { couponTouches: touched });
    const name = (e: Element) => `${e.tagName.toLowerCase()} ${e.getAttribute('class') ?? ''}`;
    for (const type of ['touchstart', 'click'])
      document.addEventListener(
        type,
        event => {
          const point =
            'touches' in event ? (event as TouchEvent).touches[0] : (event as MouseEvent);
          const target = event.target as Element;
          touched.push({
            type,
            at: [Math.round(point.clientX), Math.round(point.clientY)],
            target: name(target),
            onTheX: button.contains(target),
          });
        },
        { capture: true }
      );
    const centre = () => {
      const r = button.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, box: [r.x, r.y, r.width, r.height] };
    };
    const off = centre().y < 0 || centre().y > innerHeight;
    if (off) button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const { x, y, box } = centre();
    const top = document.elementFromPoint(x, y);
    return {
      x,
      y,
      box: box.map(Math.round),
      scrolled: off,
      onTop: top ? name(top) : null,
      onTopIsTheX: button.contains(top),
      scroll: [scrollX, scrollY],
      screen: [innerWidth, innerHeight],
    };
  });
  console.log(`coupon X: ${JSON.stringify(at)}`);
  expect(at.onTopIsTheX, 'the X is on top at its centre').toBe(true);
  // Aimed at the centre, a touch arrived left of it by exactly scrollX, at the X's edge: add it back. "coupon touch" shows where it landed.
  await page.touchscreen.tap(at.x + at.scroll[0]!, at.y);
  await page.waitForTimeout(1_500);
  await widths('after the touch');
  const touches = await page.evaluate(
    () => (window as unknown as { couponTouches: object[] }).couponTouches
  );
  console.log(`coupon touch: ${JSON.stringify(touches)}`);
  await expect(applied, 'a touch on the X removes the coupon').toBeHidden();
  await expect(field).toHaveValue('');
  await totalIs(full);
  await fits(page);
});

test('back from a search result restores the Arabic word and its result', async ({
  page,
}: {
  page: Page;
}) => {
  const word = 'محفظة';
  await open(page, `${SHOP.origin}/search`);
  await refuseCookies(page);
  const form = page.getByRole('main').getByRole('search');
  const field = form.getByRole('textbox');
  // Don't match a header or autocomplete suggestion: this link is in the results, outside the form.
  const result = page.getByRole('main').getByRole('link', { name: new RegExp(WALLET.name) });
  await expect(field).toHaveValue('');
  await field.tap();
  await field.fill(word);
  await form.locator('button[type=submit]').tap();
  await expect(result.first()).toBeVisible();
  const resultsPage = page.url();
  await result.first().tap();
  await expect(page).toHaveURL(/\/products\/[^/?]+/);
  await expect(page.getByRole('heading', { level: 1, name: WALLET.name })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(resultsPage);
  await expect(field).toHaveValue(word);
  await expect(result.first()).toBeVisible();
  await page.reload({ waitUntil: 'load' });
  await expect(field).toHaveValue(word);
  await expect(result.first()).toBeVisible();
  await fits(page);
});

// this shopper never answers the cookie notice: it may not stand in the way of an order
test('a cash order is placed for the product and the delivery', async ({ page }) => {
  const total = BAG.price + DELIVERY;
  await openProduct(page, BAG.name);
  await addAndOpenCart(page);
  await toPayment(page, 'cash', '01212345678');
  await page.locator('input[name=paymentMethod][value=cod]').check();
  await page.getByRole('button', { name: new RegExp(`^تأكيد الطلب · ${total}(\\.00)? `) }).tap();
  await expect(page).toHaveURL(/\/checkout\/success/);
  const slip = page.getByRole('region', { name: 'فاتورة الطلب' });
  await expect(slip.getByRole('status')).toContainText('الدفع عند الاستلام');
  await expect(slip).toContainText(egp(DELIVERY, 'التوصيل'));
  await expect(slip).toContainText(egp(total, 'الإجمالي'));
  await fits(page);
});

test('an InstaPay order shows how to pay, and the receipt reaches the shop', async ({ page }) => {
  const total = WALLET.price + DELIVERY;
  await open(page, SHOP.origin);
  await refuseCookies(page);
  await openProduct(page, WALLET.name);
  await addAndOpenCart(page);
  await toPayment(page, 'instapay', '01098765432');
  await page.locator('input[name=paymentMethod][value=instapay]').check();
  await page.getByRole('button', { name: new RegExp(`${total}(\\.00)? `) }).tap();
  await expect(page).toHaveURL(/\/checkout\/success/);
  const card = page.getByTestId('instapay-card');
  for (const again of [false, true]) {
    if (again) await page.reload({ waitUntil: 'load' });
    await expect(card).toContainText(egp(total));
    await expect(card).toContainText(SHOP.handle);
  }
  await fits(page);

  // any picture will do: the stack has no model that reads receipts, so the shopper types the details
  await page.locator('#instapay-receipt-file').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: await page.screenshot(),
  });
  // the page waits for the reading for up to 30 s, then offers the empty form
  await expect(page.getByTestId('instapay-receipt-form')).toBeVisible({ timeout: 45_000 });
  await fits(page);
  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Africa/Cairo' }); // 2026-12-08 19:05:00
  await page.locator('#ip-amount').fill(String(total));
  await page.locator('#ip-reference').fill('400012345678');
  await page.locator('#ip-transferDate').fill(now.slice(0, 10));
  await page.locator('#ip-transferTime').fill(now.slice(11, 16));
  await page.locator('#ip-payerName').fill('منى تجربة');
  await page.getByRole('button', { name: 'أرسل الإيصال', exact: true }).tap();
  const sent = page.getByTestId('instapay-review-notice');
  await expect(sent).toBeVisible();
  await page.reload({ waitUntil: 'load' });
  await expect(sent, 'the shop kept the receipt').toBeVisible();
});

test('a shopper opens an account, signs in, stays signed in, and sets a new password by mail', async ({
  page,
}) => {
  const email = address('shopper');
  const signIn = async (password: string) => {
    await open(page, `${SHOP.origin}/auth/login`);
    await page.locator('input[name=email]').fill(email);
    await page.locator('input[name=password]').fill(password);
    await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).tap();
    await expect(page).not.toHaveURL(/\/auth\//);
    await open(page, `${SHOP.origin}/account`);
    await page.reload({ waitUntil: 'load' });
    await expect(page).toHaveURL(/\/account/);
    await expect(page.getByText(email).first()).toBeVisible();
  };
  /** Opens the link of the newest mail since `since`, as the shopper taps it. */
  const openMailed = async (path: string, since: number) => {
    const { html = '' } = await mailTo(`the ${path} mail`, email, since);
    // The token rides in the query (a link mailed before the move) or in the #fragment (the new form): both must open.
    const link = new RegExp(`href="(https://[^"]+/auth/${path}[?#][^"]+)"`).exec(html)?.[1];
    expect(link, `the mail carries the link to ${path}`).toBeTruthy();
    expect(new URL(link!).origin, 'the link leads to this shop').toBe(SHOP.origin);
    expect(new URL(link!).pathname, 'the mailed link keeps the Arabic page').not.toMatch(/^\/en\//);
    await page.goto(link!.replace(/&amp;/g, '&'));
  };

  await test.step('sign-up', async () => {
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
    await openMailed('verify-email', since);
    await page.getByRole('link', { name: /^(الذهاب لتسجيل الدخول|Go to Login)$/ }).tap();
    await expect(page).toHaveURL(/\/auth\/login/);
  });
  await test.step('sign-in', () => signIn(PASSWORD));

  await test.step('forgotten password', async () => {
    await page.context().clearCookies();
    const since = Date.now();
    await open(page, `${SHOP.origin}/auth/forgot-password`);
    await page.locator('input[name=email]').fill(email);
    await page.getByRole('button', { name: 'إرسال رابط إعادة التعيين', exact: true }).tap();
    await expect(page.getByText('تحقق من بريدك الإلكتروني')).toBeVisible();
    await openMailed('reset-password', since);
    const fields = page.locator('input[autocomplete="new-password"]');
    await fields.nth(0).fill(`${PASSWORD}-2`);
    await fields.nth(1).fill(`${PASSWORD}-2`);
    await page.locator('form button[type=submit]').tap();
    await expect(page.getByText(/كلمة المرور اتغيّرت|Password reset successfully/)).toBeVisible();
    await page.context().clearCookies();
    await signIn(`${PASSWORD}-2`);
  });
});
