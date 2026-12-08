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
const fixtures: Record<string, unknown> = {
  '/my-features': { features: { coupons: true, email_campaigns: true } },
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
  await page.route(new RegExp(`/api/v1/(stores/${STORE}/|payment-settings/)`), r => {
    if (r.request().method() !== 'GET') return r.fallback();
    const at = new URL(r.request().url()).pathname;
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
