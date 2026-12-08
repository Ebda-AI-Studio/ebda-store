import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

/**
 * The Assistant button must never lie on another control: a click on "Add the product", "Save product", "Mark Paid" or the
 * order's "..." menu opened the Assistant instead. jsdom has no layout, so the browser is asked which element is on top of
 * every visible control (centre, edges, corners), through the whole scroll and with the order menu open.
 *
 * Runs in the Builder E2E job (ar/en): 360, 390, 500, 820, 1164, 1280 and 1440 px. SHOTS_DIR=<dir> writes pictures.
 */
const STORE = '0a0b0c0d-0000-4000-8000-00000000e2e0';
const ORDER = '0a0b0c0d-0000-4000-8000-0000000000a1';
const PRODUCT = '0a0b0c0d-0000-4000-8000-0000000000b1';

const order = {
  id: ORDER,
  storeId: STORE,
  orderNumber: 'ORD-TEST-1',
  status: 'pending',
  paymentStatus: 'unpaid',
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
      productId: PRODUCT,
      productName: 'Test shirt',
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
      provider: 'cod',
      status: 'cod_pending',
      amount: 51000,
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  ],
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

async function open(page: Page, path: string, lang: string, baseURL: string) {
  await page.context().addCookies([{ name: 'admin-lang', value: lang, url: baseURL }]);
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e'));
  const json = (data: unknown) => ({
    status: 200,
    contentType: 'application/json',
    headers: {
      'Access-Control-Allow-Origin': baseURL,
      'Access-Control-Allow-Credentials': 'true',
    },
    body: JSON.stringify({ success: true, data }),
  });
  const refused = {
    ...json(null),
    status: 404,
    body: JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'no fixture' } }),
  };
  const orders = Array.from({ length: 12 }, (_, i) => ({
    ...order,
    id: i ? `${ORDER.slice(0, -2)}${10 + i}` : ORDER,
    orderNumber: `ORD-TEST-${i + 1}`,
  }));
  // Every read under the store answers with this fixture or 404, so a page shows its content or its own error state. The
  // shared mock's `{}` for an unknown path crashes cards that expect a shape, and a crashed page has nothing to cover.
  await page.route(new RegExp(`/api/v1/stores/${STORE}/`), r => {
    if (r.request().method() !== 'GET') return r.fallback();
    const path = new URL(r.request().url()).pathname.split(STORE)[1];
    if (path === '/assistant/status')
      return r.fulfill(json({ enabled: true, mode: 'answer-only' }));
    if (path === `/orders/${ORDER}`) return r.fulfill(json({ order }));
    if (path === '/orders')
      return r.fulfill(json({ orders, meta: { page: 1, limit: 20, total: 12, totalPages: 1 } }));
    if (path === `/products/${PRODUCT}`) return r.fulfill(json({ product }));
    if (path === '/categories') return r.fallback();
    return r.fulfill(refused);
  });
  await page.goto(path);
  // without the launcher on the page every check below would pass for nothing
  await expect(page.locator('#assistant-launcher')).toBeVisible({ timeout: 60_000 });
}

/** Every visible control of the page whose centre or corner answers with the Assistant button instead of itself. */
async function coveredControls(page: Page) {
  return page.evaluate(() => {
    const launcher = document.getElementById('assistant-launcher');
    const covered: string[] = [];
    let checked = 0;
    const controls = document.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, textarea, [role="button"], [role="menuitem"], [role="tab"], [role="switch"]'
    );
    for (const el of controls) {
      if (el === launcher || !el.checkVisibility({ visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      let seen = false;
      for (const x of [r.left + 4, r.left + r.width / 2, r.right - 4])
        for (const y of [r.top + 4, r.top + r.height / 2, r.bottom - 4]) {
          if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
          seen = true;
          if (!launcher?.contains(document.elementFromPoint(x, y))) continue;
          // Would the control answer here without the Assistant? If not (it is scrolled behind the top bar), the bar hides
          // it, with or without the Assistant.
          const below = document.elementsFromPoint(x, y).find(e => !launcher.contains(e));
          if (below && el.contains(below)) {
            const name = el.getAttribute('aria-label') || el.textContent?.trim() || el.id;
            covered.push(`${el.tagName.toLowerCase()} "${name.slice(0, 40)}"`);
          }
        }
      if (seen) checked++;
    }
    return { checked, covered: [...new Set(covered)] };
  });
}

const S = `/stores/${STORE}`;
const PAGES = [
  // `has`: what must be on screen, so a crashed or empty page can never pass
  { id: 'order', path: `${S}/orders/${ORDER}`, has: /^(Mark Paid|علّم الطلب مدفوع)$/ },
  { id: 'order-list', path: `${S}/orders`, has: /ORD-TEST-12/ },
  { id: 'product-new', path: `${S}/products/new`, has: /^(Add the product|ضيف المنتج)$/ },
  {
    id: 'product-edit',
    path: `${S}/products/${PRODUCT}/edit`,
    has: /^(Save product|احفظ المنتج)$/,
  },
  { id: 'returns', path: `${S}/returns`, has: null },
  { id: 'coupons', path: `${S}/coupons`, has: null },
  { id: 'shipping', path: `${S}/shipping`, has: null },
];

const WIDTHS: Record<string, number[]> = {
  '390': [360, 390, 500],
  '820': [820],
  '1280': [1164, 1280, 1440],
};

async function shot(page: Page, name: string) {
  if (!process.env.SHOTS_DIR) return;
  mkdirSync(process.env.SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`) });
}

for (const p of PAGES) {
  test(`the Assistant button covers no control: ${p.id}`, async ({ page, baseURL }, info) => {
    const [lang, size] = info.project.name.split('-');
    const widths = WIDTHS[size];
    await page.setViewportSize({ width: widths[0], height: 713 });
    await open(page, p.path, lang, baseURL!);
    await page.waitForLoadState('networkidle');
    if (p.has)
      await expect(page.getByText(p.has).filter({ visible: true }).first()).toBeVisible({
        timeout: 30_000, // the first visit compiles the page
      });
    await expect(page.getByText(/^(Something went wrong|حصلت مشكلة)$/)).toHaveCount(0);
    const found: string[] = [];
    const check = async (where: string) => {
      const r = await coveredControls(page);
      expect(r.checked, `${where}: controls on screen`).toBeGreaterThan(2);
      found.push(...r.covered.map(c => `${where}: ${c}`));
    };
    for (const width of widths) {
      await page.setViewportSize({ width, height: 713 });
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      // steps smaller than the button, so no control can slip past it between two positions
      for (let y = 0; y <= Math.max(0, height - 713) + 39; y += 40) {
        await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), y);
        await check(`${width}px, scroll ${y}`);
      }
      await shot(page, `assistant-${p.id}-${lang}-${width}`);
      if (p.id === 'order') {
        const more = page.getByRole('toolbar').last().locator('[aria-haspopup="menu"]');
        // a real tap: it must open the menu, not the Assistant
        await more
          .click({ timeout: 3000 })
          .catch(() => found.push(`${width}px: "..." not clickable`));
        await check(`${width}px, menu open`);
        await shot(page, `assistant-order-menu-${lang}-${width}`);
        await page.mouse.click(5, 300);
      }
    }
    expect([...new Set(found)]).toEqual([]);
    // and the Assistant itself still opens
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('#assistant-launcher').click();
    await expect(page.locator('#assistant-panel')).toBeVisible();
  });
}
