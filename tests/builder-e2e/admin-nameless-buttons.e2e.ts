/**
 * Every button on the checked admin pages has an accessible name, in Arabic and English. The name is the one the browser computes
 * (the accessibility tree), not a scan of the source: aria-label, aria-labelledby, visible text, title and a labelled child all count.
 * Made-up data, in-memory API; a card without a fixture shows its own error state.
 */
import { test, expect, type Page } from '@playwright/test';

const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const PRODUCT = '0a0b0c0d-0000-4000-8000-0000000000b1';
const S = `/stores/${STORE}`;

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
  shippingAddress: {
    firstName: 'Test',
    lastName: 'Shopper',
    phone: '01000000000',
    email: 'shopper@example.test',
    city: 'Cairo',
  },
  items: [
    { id: 'i1', name: 'Test shirt', quantity: 1, price: 45000, total: 45000, productId: PRODUCT },
  ],
  payments: [],
};
const product = {
  id: PRODUCT,
  storeId: STORE,
  slug: 'test-shirt',
  name: 'Test shirt',
  nameAr: 'قميص تجربة',
  description: 'A shirt',
  descriptionAr: 'قميص',
  price: 45000,
  quantity: 5,
  status: 'active',
  images: [
    { id: 'im1', url: '/logo-on-light.svg', alt: 'front', position: 0 },
    { id: 'im2', url: '/logo-on-light.svg', alt: 'back', position: 1 },
  ],
  variants: [],
  options: [],
  tags: ['summer', 'cotton'],
  categories: [{ categoryId: 'c1', category: { id: 'c1', name: 'Shirts' } }],
  store: { id: STORE, name: 'Mona Dates', slug: 'e2e-store' },
};
const customer = {
  id: 'c1',
  firstName: 'Test',
  lastName: 'Shopper',
  email: 'shopper@example.test',
  phone: '01000000000',
  totalOrders: 1,
  totalSpent: 51000,
  avgOrderValue: 51000,
  lastOrderDate: '2026-12-01T10:00:00.000Z',
  isGuest: false,
};
const fixtures: Record<string, unknown> = {
  '/my-features': { features: { coupons: true, 'accounting.invoicing': true } },
  '/orders': { orders: [order], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } },
  '/orders/o1': { order },
  [`/products/${PRODUCT}`]: { product },
  '/shipping/area-rates': {
    rates: [
      {
        id: 'r1',
        country: 'Egypt',
        countryAr: 'مصر',
        governorate: 'Cairo',
        governorateAr: 'القاهرة',
        area: 'Nasr City',
        areaAr: 'مدينة نصر',
        deliveryFee: 5000,
        freeShippingThreshold: 100000,
        isActive: true,
        position: 0,
      },
    ],
  },
  '/categories': { categories: [{ id: 'c1', name: 'Shirts', nameAr: 'قمصان' }] },
  '/size-charts': { sizeCharts: [] },
  '/customers': {
    data: [customer],
    meta: { page: 1, perPage: 20, total: 1, totalPages: 1, truncated: false },
  },
};

const PAGES: Array<{ name: string; path: string }> = [
  { name: 'order page', path: `${S}/orders/o1` },
  { name: 'product edit', path: `${S}/products/${PRODUCT}/edit` },
  { name: 'invoice', path: `${S}/orders/o1/invoice` },
  { name: 'customers', path: `${S}/customers` },
  { name: 'shipping', path: `${S}/shipping` },
  { name: 'settings', path: `${S}/settings` },
];

/** Lines of the page's accessibility snapshot that are a button (or link) with no name. */
export function namelessLines(snapshot: string): string[] {
  return snapshot
    .split('\n')
    .filter(
      l => /^\s*- (button|link)(?: \[[^\]]*\])*:?\s*$/.test(l) || /^\s*- (button|link):?$/.test(l)
    );
}

async function open(page: Page, path: string, lang: string, baseURL: string) {
  await page.context().addCookies([{ name: 'admin-lang', value: lang, url: baseURL }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  const headers = {
    'Access-Control-Allow-Origin': baseURL,
    'Access-Control-Allow-Credentials': 'true',
  };
  await page.route(new RegExp(`/api/v1/((admin/)?stores/${STORE}/|payment-settings/)`), r => {
    const method = r.request().method();
    if (method === 'OPTIONS') return r.fallback();
    if (method !== 'GET') return r.fallback();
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
  await page.waitForTimeout(2500);
}

test.beforeEach(() => {
  // the phone layout has its own buttons (bottom bar, drawers): measured too
  test.skip(test.info().project.name.endsWith('-820'), 'between the two measured widths');
});

test('product edit: the personalisation label and switch are tappable at 390 px', async ({
  page,
  baseURL,
}) => {
  test.skip(!test.info().project.name.endsWith('-390'), 'measured at 390 px once per language');
  const lang = test.info().project.metadata.locale as string;
  await open(page, `${S}/products/${PRODUCT}/edit`, lang, baseURL!);
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  const section = page.getByTestId('product-section-personalisation');
  const trigger = section.locator('button[aria-expanded]');
  if ((await trigger.getAttribute('aria-expanded')) === 'false') await trigger.click();
  const name = lang === 'ar' ? 'اسمح للعميل يكتب تخصيص' : 'Allow personalisation';
  const control = section.getByRole('switch', { name, exact: true });
  const label = section.locator('label[for]').filter({ hasText: name });
  for (const target of [label, control]) {
    await expect(target).toBeVisible();
    const rect = (await target.boundingBox())!;
    expect(rect.height).toBeGreaterThanOrEqual(44);
    expect(rect.width).toBeGreaterThanOrEqual(44);
  }
  await expect(control).toHaveAttribute('aria-checked', 'false');
  await label.click({ position: { x: 8, y: 4 } });
  await expect(control).toHaveAttribute('aria-checked', 'true');
  const rect = (await control.boundingBox())!;
  await control.click({ position: { x: rect.width / 2, y: 4 } });
  await expect(control).toHaveAttribute('aria-checked', 'false');
});

for (const p of PAGES)
  test(`${p.name}: no button without an accessible name`, async ({ page, baseURL }) => {
    const lang = test.info().project.metadata.locale as string;
    await open(page, p.path, lang, baseURL!);
    const snapshot = await page.locator('body').ariaSnapshot();
    // the detector can fail: an icon-only button planted in the page must show up in the same snapshot
    await page.evaluate(() => {
      const b = document.createElement('button');
      b.innerHTML = '<svg width="8" height="8"></svg>';
      document.querySelector('main')!.appendChild(b);
    });
    expect(namelessLines(await page.locator('body').ariaSnapshot())).toHaveLength(
      namelessLines(snapshot).length + 1
    );
    // the page really rendered its data (not an error state), so the count below is a count of the real page
    const marker: Record<string, string> = {
      'order page': 'shopper@example.test',
      customers: 'Shopper',
      shipping: lang === 'ar' ? 'القاهرة' : 'Cairo',
    };
    if (marker[p.name])
      expect(snapshot + (await page.locator('body').innerText())).toContain(marker[p.name]!);
    if (p.name === 'product edit')
      await expect(page.locator('input[value="Test shirt"]').first()).toBeVisible();
    expect((await page.locator('main').innerText()).length, 'the page has content').toBeGreaterThan(
      100
    );
    const bad = namelessLines(snapshot);
    test.info().annotations.push({ type: 'nameless', description: String(bad.length) });
    if (bad.length) console.log(`[${p.name} ${lang}] nameless: ${bad.length}\n${bad.join('\n')}`);
    expect(bad, `${p.name} (${lang})`).toEqual([]);
  });
