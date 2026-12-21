import { test, expect, type Page } from '@playwright/test';
import { countTapTargets, measureTapTargets } from '../tap-targets/measure';

/**
 * Admin tap-target guard (TAP-44-1, canon decision 40): in a real browser at 390 px a merchant admin control must have a MEASURED hit area
 * of at least 44 px everywhere, and at least 48 px on the one-handed merchant flows (the screens a merchant runs with one thumb: the
 * dashboard and the order inbox). Same measurement as the storefront guard (tests/tap-targets/measure.ts). Made-up data, in-memory API.
 *
 * NOT covered here (another builder owns it, #1442): the order detail page, its ActionFooter and the packing slip.
 * ALLOW is empty on purpose: a control that cannot reach the size is fixed, not listed.
 */
const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const S = `/stores/${STORE}`;

/** One-handed merchant flows: 48 px. */
const ONE_HANDED_FLOWS: Array<{ name: string; path: string }> = [
  { name: 'dashboard', path: S },
  { name: 'orders inbox', path: `${S}/orders` },
];
/** Every other checked admin screen: 44 px. */
const OTHER_FLOWS: Array<{ name: string; path: string }> = [
  { name: 'coupons', path: `${S}/coupons` },
];
const ONE_HANDED_MIN = 48;
const MIN = 44;
const ALLOW: string[] = [];

const order = {
  id: 'o1',
  storeId: STORE,
  orderNumber: 'ORD-TEST-1',
  status: 'pending',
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
  items: [],
  payments: [],
};
const fixtures: Record<string, unknown> = {
  '/my-features': { features: { coupons: true } },
  '/orders': { orders: [order], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } },
  '/analytics/low-stock': { products: [], total: 0 },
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
    sales: [1, 2, 3].map(d => ({ date: `2026-12-0${d}`, revenue: 400000, orders: 3 })),
  },
  '/analytics/top-products': { products: [] },
  '/analytics/payment-status': { payments: [] },
  '/coupons': { coupons: [], groups: [] },
};

async function open(page: Page, path: string, overrides: Record<string, unknown> = {}) {
  const lang = test.info().project.metadata.locale as string;
  const baseURL = test.info().project.use.baseURL!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().addCookies([{ name: 'admin-lang', value: lang, url: baseURL }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  const headers = {
    'Access-Control-Allow-Origin': baseURL,
    'Access-Control-Allow-Credentials': 'true',
  };
  await page.route(new RegExp(`/api/v1/((admin/)?stores/${STORE}/|payment-settings/)`), r => {
    if (r.request().method() !== 'GET') return r.fallback();
    const at = new URL(r.request().url()).pathname;
    const data = at.includes('/payment-settings/')
      ? { storeConfigs: [] }
      : { ...fixtures, ...overrides }[at.split(STORE)[1]!];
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
  await page.waitForTimeout(1500);
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
}

test.beforeEach(() => {
  test.skip(!test.info().project.name.endsWith('-390'), 'measured at 390 px once per language');
});

/**
 * The one-handed controls are marked `data-tap48` in the admin source (dashboard period switch; orders status chips and search box).
 * They must measure 48 px; every other control on the same screens 44 px. Removing a marker fails the count below.
 */
const ONE_HANDED_SELECTOR = '[data-tap48]';
const cases = [
  ...ONE_HANDED_FLOWS.map(f => ({ ...f, tap48: true })),
  ...OTHER_FLOWS.map(f => ({ ...f, tap48: false })),
];
for (const f of cases) {
  test(`admin ${f.name}: every control is at least 44 px${f.tap48 ? ', the one-handed ones 48 px' : ''} at 390`, async ({
    page,
  }) => {
    await open(page, f.path);
    // a blank or error shell measures zero offenders and would pass
    expect(await countTapTargets(page), 'the screen rendered controls').toBeGreaterThan(3);
    const keep = (x: { exempt?: string; label: string }) => !x.exempt && !ALLOW.includes(x.label);
    const found44 = (await measureTapTargets(page, MIN)).filter(keep);
    expect(
      found44.map(x => `${x.label} ${x.hitWidth}x${x.hitHeight} | ${x.path}`),
      `controls under ${MIN} px on ${f.name}`
    ).toEqual([]);
    if (f.tap48) {
      expect(
        await page.locator(`${ONE_HANDED_SELECTOR} :is(button, a[href], input, select)`).count(),
        'the one-handed controls are marked data-tap48'
      ).toBeGreaterThan(0);
      const found48 = (await measureTapTargets(page, ONE_HANDED_MIN, ONE_HANDED_SELECTOR)).filter(
        keep
      );
      expect(
        found48.map(x => `${x.label} ${x.hitWidth}x${x.hitHeight} | ${x.path}`),
        `one-handed controls under ${ONE_HANDED_MIN} px on ${f.name}`
      ).toEqual([]);
    }
  });
}

test('order inbox: the 48 px label toggles the 20 px checkbox without opening the row', async ({
  page,
}) => {
  await open(page, `${S}/orders`, {
    '/orders': {
      orders: [
        {
          ...order,
          paymentStatus: 'unpaid',
          payments: [
            {
              id: 'pay1',
              provider: 'cod',
              status: 'cod_pending',
              amount: order.total,
              createdAt: order.createdAt,
            },
          ],
        },
      ],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
    },
  });
  const label = page.locator('label[data-tap48]').filter({ has: page.getByRole('checkbox') });
  await expect(label).toBeVisible();
  const checkbox = label.getByRole('checkbox');
  const target = (await label.boundingBox())!;
  const glyph = (await checkbox.boundingBox())!;
  expect(target.width).toBeGreaterThanOrEqual(ONE_HANDED_MIN);
  expect(target.height).toBeGreaterThanOrEqual(ONE_HANDED_MIN);
  expect([glyph.width, glyph.height]).toEqual([20, 20]);
  await label.click({ position: { x: 5, y: 5 } });
  await expect(checkbox).toBeChecked();
  await expect(page).toHaveURL(new RegExp(`${S}/orders(?:\\?|$)`));
});
