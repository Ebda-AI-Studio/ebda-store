import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

/**
 * Merchant screens that were wider than a phone or squeezed on one, measured in a real browser (jsdom has no layout). Made-up data.
 * Each case sets its own width, so it runs once per language. SHOTS_DIR=<dir> also writes pictures of the changed screens.
 */
const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const S = `/stores/${STORE}`;

const campaign = {
  id: 'c1',
  storeId: STORE,
  name: 'Winter sale',
  subject: 'Winter sale',
  subjectAr: 'تخفيضات الشتا',
  bodyHtml: '<p>Hello</p>',
  bodyHtmlAr: '<p>أهلا</p>',
  localeStrategy: 'subscriber',
  status: 'draft',
  lastError: 'SEND_STALLED',
  recipientCount: 120,
  sentCount: 80,
  failedCount: 1,
  scheduledAt: null,
  sentAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const recipient = (id: string, status: string, error: string | null) => ({
  id,
  email: `${id}@example.test`,
  locale: 'ar',
  status,
  error,
  sentAt: status === 'sent' ? '2026-12-01T10:05:00.000Z' : null,
  unsubscribedAt: null,
  customerId: null,
});
const order = {
  id: 'o1',
  storeId: STORE,
  orderNumber: 'ORD-TEST-1',
  status: 'cancelled', // paid online after it was cancelled: the case the hint in its menu is for
  paymentStatus: 'pending',
  source: 'web',
  subtotal: 45000,
  tax: 0,
  shipping: 6000,
  codFee: 0,
  discount: 0,
  total: 51000,
  currency: 'EGP',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  shippingAddress: { firstName: 'Test', lastName: 'Shopper', phone: '01000000000', city: 'Cairo' },
  items: [
    {
      id: 'i1',
      productId: 'p1',
      productName: 'Cotton shirt',
      variantName: null,
      sku: null,
      quantity: 1,
      price: 45000,
      total: 45000,
    },
  ],
  payments: [
    {
      id: 'pay1',
      provider: 'paymob',
      status: 'pending',
      amount: 51000,
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  ],
};
const fixtures: Record<string, unknown> = {
  '/my-features': {
    features: {
      coupons: true,
      email_campaigns: true,
      push_notifications: true,
      'accounting.basic': true,
    },
  },
  // the notifications screen shows its error box, not the form, when either of these reads is refused
  '/notifications/configs': { configs: {} },
  '/notifications/events': { events: {} },
  '/campaigns/c1': {
    campaign,
    statusCounts: { queued: 39, sent: 80, failed: 1, bounced: 0, unsubscribed: 0 },
    hasSendHistory: true,
  },
  '/campaigns/audience': {
    count: 120,
    left: 39,
    dailyCap: 1000,
    sentLast24h: 80,
    remainingToday: 920,
  },
  // stopped, and everyone on the list is done
  '/campaigns/c3': {
    campaign: { ...campaign, id: 'c3', sentCount: 119 },
    statusCounts: { queued: 0, sent: 119, failed: 1, bounced: 0, unsubscribed: 0 },
    hasSendHistory: true,
  },
  '/campaigns/audience?c3': {
    count: 120,
    left: 0,
    dailyCap: 1000,
    sentLast24h: 119,
    remainingToday: 881,
  },
  '/campaigns/c2': {
    campaign: { ...campaign, id: 'c2', status: 'sent', lastError: null, sentCount: 1 },
    statusCounts: { queued: 0, sent: 1, failed: 2, bounced: 0, unsubscribed: 1 },
    hasSendHistory: true,
  },
  '/campaigns/c2/recipients': {
    recipients: [
      recipient('a', 'sent', null),
      recipient('b', 'failed', 'SEND_OUTCOME_UNKNOWN'),
      recipient('c', 'failed', 'Mailbox unavailable'),
      recipient('d', 'unsubscribed', 'CONSENT_WITHDRAWN_BEFORE_SEND'),
    ],
    nextCursor: null,
  },
  '/orders/o1': { order },
  '/orders': { orders: [order], meta: { page: 1, limit: 1, total: 3, totalPages: 3 } },
  '/analytics/low-stock': { products: [], total: 45 },
  '/analytics/dashboard': {
    stats: {
      totalRevenue: 4821600,
      totalOrders: 28,
      totalCustomers: 24,
      averageOrderValue: 172200,
      conversionRate: 2.4,
      conversionViews: 1160,
      revenueChange: 12,
      ordersChange: 8,
      customersChange: 4,
      previousRevenue: 4305000,
      previousOrders: 26,
    },
  },
  '/analytics/sales': {
    sales: [1, 2, 3, 4, 5, 6, 7].map(d => ({
      date: `2026-12-0${d}`,
      revenue: 400000 + d * 80000,
      orders: 3 + (d % 3),
    })),
  },
  '/analytics/top-products': {
    products: [
      { id: 'p1', name: 'Cotton shirt', nameAr: 'قميص قطن', revenue: 450000, quantity: 10 },
    ],
  },
  '/analytics/payment-status': { payments: [{ status: 'pending', revenue: 102000, orders: 2 }] },
  '/analytics/stock-snapshot': {
    stockValue: 1250000,
    stockedProducts: 30,
    uncostedProducts: 0,
    openBackorderCount: 0,
    backorderedDemandValue: 0,
    reorderRulesCount: 2,
  },
  '/finance/dashboard': {
    thisMonth: { revenue: 3900000, expenses: 1200000, net: 2700000, costsStatus: 'known' },
    cash: [],
    stockValue: 1250000,
    stockedProducts: 30,
    uncostedProducts: 0,
  },
  '/insights/segments': { segments: [{ segment: 'new_customer', count: 18 }] },
  '/push/status': { available: true, subscribers: 24 },
  '/push/broadcasts': {
    broadcasts: [
      {
        id: 'b1',
        title: 'تخفيضات الشتا',
        recipients: 24,
        delivered: 21,
        failed: 3,
        sentAt: Date.parse('2026-12-01T10:00:00.000Z'),
      },
    ],
  },
  '/coupons': { coupons: [], groups: [] },
  '/tax/profile': {
    profile: {
      status: 'none',
      taxRegistrationNumber: null,
      legalName: null,
      attestedAt: null,
      submittedAt: null,
      reviewedAt: null,
      verifiedAt: null,
      revokedAt: null,
      rejectionReason: null,
      documents: [],
    },
  },
  '/tax/settings': { settings: { taxEnabled: true, taxIncludedInPrice: true } },
  '/tax/rates': {
    rates: [
      {
        id: 'r1',
        name: 'VAT',
        nameAr: 'ضريبة القيمة المضافة',
        rate: 14,
        isActive: true,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ],
  },
  '/campaigns': { campaigns: [campaign], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } },
  '/insights/dashboard': {
    aov: { thisPeriodFils: 172200, lastPeriodFils: 160000 },
    mrr30d: 4821600,
    repeatPurchaseRate: 0.25,
    repeatPurchaseBuyers: 24,
    topSegment: { segment: 'new_customer', count: 18, revenueContributionFils: 1132000 },
    topSkus: [],
    yesterdayFunnel: null,
  },
  '/insights/narration/segment': {
    narration: {
      en: 'New customers brought 11,320 EGP this month.',
      ar: 'العملاء الجدد جابوا 11,320 جنيه الشهر ده.',
    },
  },
  '/insights/forecast': {
    revenue: { status: 'insufficient', historyDays: 20, neededDays: 56 },
    stockout: {
      rows: [
        {
          productId: 'p1',
          variantId: 'v1',
          name: 'Cotton shirt',
          nameAr: 'قميص قطن',
          variantName: 'Large / Red',
          variantNameAr: 'كبير / أحمر',
          stock: 4,
          stockoutDate: '2026-12-20',
          daysOfCover: 12,
          demand30d: 10,
          confidence: 'high',
        },
      ],
      notEnoughSales: 0,
      fineForNow: 3,
    },
  },
};

async function open(page: Page, path: string, width: number) {
  const lang = test.info().project.metadata.locale as string;
  const baseURL = test.info().project.use.baseURL!;
  await page.setViewportSize({ width, height: 900 });
  await page.context().addCookies([{ name: 'admin-lang', value: lang, url: baseURL }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  const headers = {
    'Access-Control-Allow-Origin': baseURL,
    'Access-Control-Allow-Credentials': 'true',
  };
  await page.route(new RegExp(`/api/v1/((admin/)?stores/${STORE}/|payment-settings/)`), r => {
    if (r.request().method() !== 'GET') return r.fallback();
    const url = new URL(r.request().url());
    const at = url.pathname + (url.searchParams.get('campaignId') === 'c3' ? '?c3' : '');
    const data = at.includes('/payment-settings/')
      ? { storeConfigs: [] }
      : fixtures[at.split(STORE)[1]!];
    return r.fulfill({
      status: data ? 200 : 404,
      contentType: 'application/json',
      headers,
      body: JSON.stringify(
        data
          ? { success: true, data }
          : { success: false, error: { code: 'NOT_FOUND', message: 'no fixture' } }
      ),
    });
  });
  await page.goto(path);
  await expect(page.locator('main').first()).toBeVisible({ timeout: 60_000 });
}

async function shot(page: Page, name: string) {
  if (!process.env.SHOTS_DIR) return;
  mkdirSync(process.env.SHOTS_DIR, { recursive: true });
  const lang = test.info().project.metadata.locale as string;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.screenshot({
    path: join(process.env.SHOTS_DIR, `${name}-${lang}.png`),
    fullPage: true,
  });
}

/** What sticks out of the screen, so a failure names it. */
const tooWide = (page: Page) =>
  page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    // A card that hides its overflow keeps the page narrow and cuts its button off instead: that counts too.
    const cut = [...document.querySelectorAll<HTMLElement>('main button, main input, main select')]
      .filter(e => {
        const r = e.getBoundingClientRect();
        if (r.width < 8) return false;
        for (let p = e.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement) {
          const o = getComputedStyle(p).overflowX;
          if (o === 'auto' || o === 'scroll') return false;
          if (o === 'visible') continue;
          const box = p.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1;
        }
        return false;
      })
      .map(e => `cut off: ${e.textContent?.trim().slice(0, 30)}`);
    if (document.documentElement.scrollWidth <= w) return cut;
    return [...document.querySelectorAll<HTMLElement>('main *')]
      .filter(e => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.right > w + 1 || r.left < -1);
      })
      .slice(0, 6)
      .map(
        e =>
          `${e.tagName} ${e.className.toString().slice(0, 90)} "${e.textContent?.trim().slice(0, 30)}"`
      )
      .concat(`page ${document.documentElement.scrollWidth} of ${w}`);
  });

test.beforeEach(() => {
  test.skip(!test.info().project.name.endsWith('-390'), 'sets its own widths: once per language');
});

for (const name of ['payment-settings', 'tax'])
  test(`${name} is not wider than a 360 px phone`, async ({ page }) => {
    await open(page, `${S}/${name}`, 360);
    await expect(page.locator('main input, main button').first()).toBeVisible();
    await page.waitForTimeout(1500);
    await shot(page, `${name}-360`);
    expect(await tooWide(page)).toEqual([]);
  });

test('coupons: the search box is usable at 500 px and a search without a hit says so', async ({
  page,
}) => {
  await open(page, `${S}/coupons`, 500);
  const box = page.locator('main input[type="text"]').first();
  await expect(box).toBeVisible();
  expect((await box.boundingBox())!.width).toBeGreaterThan(300);
  await box.fill('SUMMER');
  await page.waitForTimeout(600);
  await shot(page, 'coupons-no-match-500');
  await page.setViewportSize({ width: 1280, height: 900 });
  expect((await box.boundingBox())!.width).toBeGreaterThan(300);
  await shot(page, 'coupons-no-match-1280');
});

test('security: the two-factor text is not squeezed beside the password at 500 px', async ({
  page,
}) => {
  await open(page, '/account/security', 500);
  const text = page.locator('div.p-5:has(#enroll-password) > div').first();
  await expect(text).toBeVisible();
  expect((await text.boundingBox())!.width).toBeGreaterThan(300);
  await shot(page, 'security-500');
  expect(await tooWide(page)).toEqual([]);
});

for (const width of [390, 1280])
  test(`insights and campaigns fit at ${width} px`, async ({ page }) => {
    await open(page, `${S}/insights/dashboard`, width);
    await expect(page.getByText(/48,216/)).toBeVisible();
    await expect(page.getByText(/11,320 (EGP|جنيه)/)).toBeVisible();
    await shot(page, `insights-${width}`);
    expect(await tooWide(page)).toEqual([]);
    await page.goto(`${S}/campaigns`);
    const stopped = page.locator('[data-testid="campaign-stopped"]:visible');
    await expect(stopped).toHaveCSS(
      'direction',
      test.info().project.metadata.locale === 'ar' ? 'rtl' : 'ltr'
    );
    await shot(page, `campaigns-${width}`);
    expect(await tooWide(page)).toEqual([]);
  });

for (const width of [390, 1280])
  test(`campaign page, shop home, order, push form and payment methods fit at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const ar = test.info().project.metadata.locale === 'ar';
    await open(page, `${S}/campaigns/c1`, width);
    await page.getByRole('button', { name: ar ? 'إرسال الآن' : 'Send now' }).click();
    await expect(page.getByText(ar ? /39 شخص لسه فاضلين/ : /39 people who are left/)).toBeVisible();
    await shot(page, `campaign-stopped-${width}`);
    expect(await tooWide(page)).toEqual([]);

    // Nobody left: the answer is where the merchant is looking, not above the top of the screen.
    await page.goto(`${S}/campaigns/c3`);
    await page.getByRole('button', { name: ar ? 'إرسال الآن' : 'Send now' }).click();
    const refused = page.getByText(ar ? /مفيش حد فاضل نبعتها له/ : /nobody left to send it to/);
    await expect(refused).toBeVisible();
    await page.waitForTimeout(800); // the page scrolls smoothly
    await expect.soft(refused).toBeInViewport({ ratio: 1 });
    await shot(page, `campaign-nobody-left-${width}`);
    expect(await tooWide(page)).toEqual([]);

    await page.goto(`${S}/campaigns/c2`);
    const reason = page.getByText(
      ar ? /الإرسال اتقطع عند الشخص ده/ : /Sending was interrupted at this person/
    );
    await expect(reason).toBeVisible();
    // on the screen itself, not beyond the edge of a table that scrolls sideways
    const at = (await reason.boundingBox())!;
    expect.soft(at.x).toBeGreaterThanOrEqual(0);
    expect.soft(at.x + at.width).toBeLessThanOrEqual(width);
    // an address is not broken in the middle where there is room
    const address = page.getByText('a@example.test').filter({ visible: true });
    expect.soft((await address.boundingBox())!.height, 'address').toBeLessThan(30);
    await shot(page, `campaign-recipients-${width}`);
    expect(await tooWide(page)).toEqual([]);

    await page.goto(S);
    await expect(page.getByText('45', { exact: true })).toBeVisible();
    const sales = page.getByText(/48,216/).first();
    await expect(sales).toBeVisible();
    // the amount starts on the side its label starts on
    await expect.soft(sales).toHaveCSS('direction', ar ? 'rtl' : 'ltr');
    await page.waitForTimeout(1000);
    await shot(page, `home-${width}`);
    expect(await tooWide(page)).toEqual([]);

    await page.goto(`${S}/orders/o1`);
    await page.getByRole('toolbar').last().locator('[aria-haspopup="menu"]').click();
    const refresh = page.getByRole('button', { name: ar ? 'تحديث حالة الدفع' : 'Refresh payment' });
    expect.soft((await refresh.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, `order-${width}`);
    expect(await tooWide(page)).toEqual([]);

    await page.goto(`${S}/notifications`);
    const push = page.locator('details:has([data-setting-id="notifications.broadcast"])');
    await push.locator('> summary').click();
    for (const box of await push.locator('input[type="text"], textarea').all())
      await box.fill('تخفيضات الشتا بدأت دلوقتي '.repeat(40));
    await page.waitForTimeout(500);
    // The log's heading has a line of its own on a phone, not a narrow column beside its two filters.
    const heading = page
      .getByRole('heading', { name: ar ? 'أحدث الإشعارات' : 'Recent Notifications' })
      .locator('..');
    await expect(heading).toBeVisible();
    if (width === 390)
      expect.soft((await heading.boundingBox())!.width, 'log heading').toBeGreaterThan(250);
    await shot(page, `push-form-${width}`);
    expect(await tooWide(page)).toEqual([]);

    await page.goto(`${S}/payment-settings`);
    await expect(page.locator('main input:visible').first()).toBeVisible();
    await page.waitForTimeout(1500);
    await shot(page, `payment-settings-${width}`);
    expect(await tooWide(page)).toEqual([]);
  });
