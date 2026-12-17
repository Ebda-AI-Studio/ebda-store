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
  shippingAddress: { firstName: 'Test', lastName: 'Shopper', phone: '01000000000', city: 'Cairo' },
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
  images: [],
  variants: [],
  options: [],
  tags: [],
};
const customer = {
  id: 'c1',
  firstName: 'Test',
  lastName: 'Shopper',
  email: 'shopper@example.test',
  phone: '01000000000',
  ordersCount: 1,
  totalSpent: 51000,
};
const fixtures: Record<string, unknown> = {
  '/my-features': { features: { coupons: true } },
  '/orders': { orders: [order], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } },
  '/orders/o1': { order },
  [`/products/${PRODUCT}`]: { product },
  '/customers': {
    customers: [customer],
    meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
  },
};

const PAGES: Array<{ name: string; path: string }> = [
  { name: 'order page', path: `${S}/orders/o1` },
  { name: 'product edit', path: `${S}/products/${PRODUCT}/edit` },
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
    if (p.name === 'order page') expect(snapshot).toContain('ORD-TEST-1');
    const bad = namelessLines(snapshot);
    test.info().annotations.push({ type: 'nameless', description: String(bad.length) });
    if (bad.length) {
      const where = await page.evaluate(() =>
        [...document.querySelectorAll('a[href]')]
          .filter(
            a =>
              !a.textContent?.trim() &&
              !a.getAttribute('aria-label') &&
              !a.getAttribute('aria-labelledby') &&
              !a.getAttribute('title')
          )
          .map(a => a.outerHTML.slice(0, 300))
      );
      console.log(`[${p.name}] empty links in the DOM:\n${where.join('\n')}`);
      const lines = snapshot.split('\n');
      const at = lines.flatMap((l, i) => (/^\s*- link:?\s*$/.test(l) ? [i] : []));
      for (const i of at) console.log(`context:\n${lines.slice(i - 2, i + 4).join('\n')}`);
    }
    if (bad.length) console.log(`[${p.name} ${lang}] nameless: ${bad.length}\n${bad.join('\n')}`);
    expect(bad, `${p.name} (${lang})`).toEqual([]);
  });
