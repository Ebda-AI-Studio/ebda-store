// HAND-RUN ONLY, no CI job: run by whoever changes InstaPay checkout or receipt upload, before asking for review.
import pg from 'pg';
import jwt from 'jsonwebtoken';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { assertLocalOnly } from './commerce-b0.guards';

/**
 * The InstaPay shopper path in a real Chromium at 390 px, Arabic, against a LOCAL stack (never production):
 *   order -> transfer details (with the hour the hold ends) -> receipt upload -> "received" -> reading shown -> the form with
 *   what happens next -> Send -> "sent, nothing else to do" -> reload and refresh: details stay, no second upload box ->
 *   the merchant's receipt list holds the sent receipt.
 *
 * Same stack, guards and skip rules as `commerce-b0.spec.ts` (see `commerce-b0.setup.md`), plus: the store has InstaPay ON with a
 * payee handle. Without `IP_REQUIRE_STACK=1` an unreachable stack SKIPS the file (a skip is not a pass).
 *
 * Env: IP_OWNER_EMAIL / IP_JWT_SECRET / IP_DB_URL (the merchant token is minted as in commerce-b0), IP_WEB_URL (default
 * http://b0-minimal.localhost:3100), IP_API_URL (default http://127.0.0.1:4100/api/v1), IP_STORE_SLUG (b0-minimal),
 * IP_PRODUCT_SLUG (linen-abaya). It creates one order (guest) and one receipt, and leaves them as QA data of the local database.
 *   IP_REQUIRE_STACK=1 npx playwright test tests/smoke/instapay-shopper-path.spec.ts --project=commerce-b0
 */
const WEB = process.env.IP_WEB_URL ?? 'http://b0-minimal.localhost:3100';
const API = process.env.IP_API_URL ?? 'http://127.0.0.1:4100/api/v1';
assertLocalOnly({ IP_WEB_URL: WEB, IP_API_URL: API });
const STORE_SLUG = process.env.IP_STORE_SLUG ?? 'b0-minimal';
const PRODUCT_SLUG = process.env.IP_PRODUCT_SLUG ?? 'linen-abaya';
const REQUIRE_STACK = process.env.IP_REQUIRE_STACK === '1';

// a 1x1 PNG: the receipt screenshot
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

type Json = Record<string, any>;
let stackUp = false;
let token = '';
let storeId = '';
let orderId = '';
let viewToken = '';

async function mintOwnerToken(email: string, secret: string, db: string): Promise<string> {
  const client = new pg.Client({ connectionString: db });
  await client.connect();
  const r = await client.query('select id, role from users where email = $1 and store_id is null', [
    email,
  ]);
  await client.end();
  expect(r.rowCount, 'the owner exists').toBe(1);
  return jwt.sign({ userId: r.rows[0].id, email, role: r.rows[0].role, tv: 0 }, secret, {
    expiresIn: '1h',
    issuer: 'ebda-api',
    audience: 'ebda-app',
  });
}

async function placeInstapayOrder(request: APIRequestContext) {
  const pub = await request.get(`${API}/public/products/${PRODUCT_SLUG}`, {
    headers: { 'x-store-id': storeId },
  });
  const body = (await pub.json()) as Json;
  const productId = (body.data.product ?? body.data).id as string;
  const h = { 'x-store-id': storeId, 'x-session-id': `ip-e2e-${Date.now()}` };
  const add = await request.post(`${API}/public/cart/items`, {
    headers: h,
    data: { productId, quantity: 1 },
  });
  expect(add.status(), await add.text()).toBeLessThan(300);
  const res = await request.post(`${API}/public/orders`, {
    headers: h,
    data: {
      paymentMethod: 'instapay',
      shippingAddress: {
        firstName: 'Receipt',
        lastName: 'Path',
        address1: '1 Test St',
        city: 'Cairo',
        phone: `+2010${String(Date.now()).slice(-8)}`,
        country: 'EG',
      },
    },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  const j = ((await res.json()) as Json).data;
  orderId = (j.order?.id ?? j.id) as string;
  viewToken = (j.viewToken ?? j.order?.viewToken ?? '') as string;
  const pay = await request.post(`${API}/payments/create`, {
    headers: h,
    data: { orderId, provider: 'instapay' },
  });
  expect(pay.status(), await pay.text()).toBe(200);
}

test.describe.configure({ mode: 'serial', retries: 0 });

test.describe('instapay shopper path @local-stack', () => {
  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    try {
      const ping = await request.get(`${API}/health`, { timeout: 4_000 }).catch(() => null);
      const web = await request.get(WEB, { timeout: 8_000 }).catch(() => null);
      const email = process.env.IP_OWNER_EMAIL;
      const secret = process.env.IP_JWT_SECRET;
      const db = process.env.IP_DB_URL;
      stackUp =
        !!ping && ping.status() < 500 && !!web && web.status() < 500 && !!(email && secret && db);
      if (!stackUp) {
        if (REQUIRE_STACK)
          throw new Error(
            `IP_REQUIRE_STACK=1 but the local stack is not usable (api=${ping?.status() ?? 'unreachable'}, web=${web?.status() ?? 'unreachable'}, credentials ${email && secret && db ? 'set' : 'MISSING'}). See commerce-b0.setup.md.`
          );
        return;
      }
      token = await mintOwnerToken(email!, secret!, db!);
      const stores = await request.get(`${API}/stores`, {
        headers: { authorization: `Bearer ${token}` },
      });
      storeId = ((await stores.json()) as Json).data.stores.find(
        (s: Json) => s.slug === STORE_SLUG
      )?.id;
      expect(storeId, `store ${STORE_SLUG}`).toBeTruthy();
      await placeInstapayOrder(request);
    } finally {
      await request.dispose();
    }
  });

  test('390 px Arabic: transfer details, upload, received, send, reload, merchant sees it', async ({
    browser,
    request,
  }) => {
    test.skip(
      !stackUp,
      'local stack not available (set IP_REQUIRE_STACK=1 to make this a failure)'
    );
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      locale: 'ar-EG',
    });
    await ctx.addInitScript(
      ([k, v]) => {
        try {
          window.sessionStorage.setItem(k, v);
        } catch {
          /* blocked */
        }
      },
      [`ebda:order-view-token:${orderId}`, viewToken]
    );
    const page = await ctx.newPage();
    const url = `${WEB}/checkout/success?orderId=${orderId}&instapay=1`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    // transfer details: told to wait for the transfer, never "confirmed"; the hold ends at an exact hour
    const card = page.getByTestId('instapay-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('ادفع عبر إنستاباي');
    await expect(card.getByText(/ادفع قبل/)).toContainText(/\d{1,2}:\d{2}/);
    await expect(page).not.toHaveTitle(/اتأكد/);
    await expect(page.locator('h1')).not.toContainText('اتأكد');

    // upload: the shopper is told it arrived and that it is not sent yet
    await page.locator('#instapay-receipt-file').setInputFiles({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect(page.getByTestId('instapay-received')).toContainText('وصلنا الإيصال');
    await expect(page.getByTestId('instapay-received')).toContainText('لسه مااتبعتش للمتجر');

    // the reading settles (read or "could not read it": manual entry), then the form with what happens next
    const form = page.getByTestId('instapay-receipt-form');
    await expect(form).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('instapay-next-steps')).toContainText('المتجر هيتأكد من التحويل');
    const fill = async (id: string, value: string, onlyIfEmpty = true) => {
      const el = page.locator(`#ip-${id}`);
      if (!onlyIfEmpty || !(await el.inputValue())) await el.fill(value);
    };
    await fill('amount', '1.00', false); // a different amount on purpose: sending is never blocked by it
    await fill('reference', String(Date.now()).padEnd(12, '7').slice(0, 12));
    await fill('transferDate', new Date().toISOString().slice(0, 10));
    await fill('transferTime', '12:30');
    await fill('payerName', 'Test Payer');

    const send = page.getByRole('button', { name: 'أرسل الإيصال' });
    expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await send.click();
    const sent = page.getByTestId('instapay-review-notice');
    await expect(sent).toContainText('الإيصال اتبعت');
    await expect(sent).toContainText('مفيش حاجة تانية');

    // reload and refresh a dozen times: the transfer details stay (reading has its own budget), no second upload box
    for (let i = 0; i < 12; i++) {
      await page.reload();
      await expect(page.getByTestId('instapay-card')).toBeVisible();
      await expect(page.getByTestId('instapay-load-error')).toHaveCount(0);
    }
    await expect(page.getByTestId('instapay-review-notice')).toBeVisible();
    await expect(page.locator('#instapay-receipt-file')).toHaveCount(0);
    await ctx.close();

    // the merchant sees the receipt that was sent, still unpaid (a receipt never confirms a payment)
    const list = await request.get(`${API}/stores/${storeId}/orders/${orderId}/instapay-receipts`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const receipts = (((await list.json()) as Json).data.receipts ?? []) as Json[];
    expect(receipts).toHaveLength(1);
    expect(receipts[0].status).toBe('submitted');
    const o = await request.get(`${API}/stores/${storeId}/orders/${orderId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const ord = ((await o.json()) as Json).data;
    expect((ord.order ?? ord).paymentStatus).not.toBe('paid');
  });
});
