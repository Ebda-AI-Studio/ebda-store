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

/**
 * `shows`: one thing only THIS screen renders, waited for before measuring. Without it the buttons of the frame alone satisfy the control
 * count and an empty screen is green.
 */
type Flow = { name: string; path: string; shows: RegExp };
/** One-handed merchant flows: 48 px. */
const ONE_HANDED_FLOWS: Flow[] = [
  { name: 'dashboard', path: S, shows: /48,216|٤٨٬٢١٦/ }, // the revenue fixture
  { name: 'orders inbox', path: `${S}/orders`, shows: /ORD-TEST-1/ },
];
/** Every other checked admin screen: 44 px. */
const OTHER_FLOWS: Flow[] = [
  { name: 'coupons', path: `${S}/coupons`, shows: /No coupons yet|مفيش كوبونات لسه/ },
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

async function open(
  page: Page,
  { path, shows }: Pick<Flow, 'path' | 'shows'>,
  overrides: Record<string, unknown> = {}
) {
  const lang = test.info().project.metadata.locale as string;
  const baseURL = test.info().project.use.baseURL!;
  // the project's own viewport is what is measured (390x844 or 1280x800, playwright.builder.config.ts)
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
  await expect(
    page.locator('main').getByText(shows).locator('visible=true').first(),
    `the screen's own content at ${path}`
  ).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
}

/**
 * DESKTOP (register row 1096): the same screens at 1280 px are a ratchet. A screen may have no more controls under 44 px than recorded
 * here (key `<language>:<screen>`; a missing key means none). Only lower a number. The 48 px one-handed rule is a phone rule: 390 only.
 */
const DESKTOP_BACKLOG: Record<string, number> = {};

const isDesktop = () => test.info().project.name.endsWith('-1280');

test.beforeEach(() => {
  test.skip(
    !/-(390|1280)$/.test(test.info().project.name),
    'measured at 390 and 1280 px once per language'
  );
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
  test(`admin ${f.name}: desktop controls under 44 px do not grow at 1280`, async ({ page }) => {
    test.skip(!isDesktop(), 'the 1280 ratchet');
    await open(page, f);
    expect(page.viewportSize()?.width).toBe(1280);
    expect(await countTapTargets(page), 'the screen rendered controls').toBeGreaterThan(3);
    const small = async () =>
      (await measureTapTargets(page, MIN)).filter(x => !x.exempt && !ALLOW.includes(x.label));
    const found = await small();
    const key = `${test.info().project.metadata.locale}:${f.name}`;
    expect(
      found.length,
      `${key}: controls under ${MIN} px at 1280\n${found.map(x => `${x.label} ${x.hitWidth}x${x.hitHeight} | ${x.path}`).join('\n')}`
    ).toBeLessThanOrEqual(DESKTOP_BACKLOG[key] ?? 0);
    // the guard can fail: one new 20 px button is reported on top of what is there
    await page.evaluate(() => {
      const b = document.createElement('button');
      b.textContent = 'x';
      b.style.cssText =
        'position:fixed;top:40%;left:40%;width:20px;height:20px;padding:0;min-width:0;min-height:0;z-index:2147483647';
      document.body.appendChild(b);
    });
    expect((await small()).length, 'an undersized control is caught').toBeGreaterThan(found.length);
  });

  test(`admin ${f.name}: every control is at least 44 px${f.tap48 ? ', the one-handed ones 48 px' : ''} at 390`, async ({
    page,
  }) => {
    test.skip(isDesktop(), 'the phone floor');
    await open(page, f);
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
  test.skip(isDesktop(), 'the phone floor');
  await open(page, ONE_HANDED_FLOWS[1]!, {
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
