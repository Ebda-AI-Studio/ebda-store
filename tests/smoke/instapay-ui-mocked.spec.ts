import { build } from 'esbuild';
import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';

/**
 * The shopper's InstaPay card in a REAL Chromium at 390 px, Arabic, with the API answered from the shapes recorded on the QA
 * store (2026-12-07, order of 3,260: upload 201, polling answers `draft` + `done`, amount 114000, looksEdited true,
 * receiverMatch null, direction unknown). No stack needed: the REAL `InstapayCard` + `InstapayReceiptUploader` are bundled with
 * esbuild and only the app shell (language, store, price, fetch client) is a thin stand-in, `harness/shims.tsx`. The server half
 * is covered on workerd (`money-journeys.test.ts` J2b/J2c). Styles are not loaded (no Tailwind here), so this checks behaviour
 * and DOM, not pixels or 44 px targets.
 *   npx playwright test tests/smoke/instapay-ui-mocked.spec.ts --project=commerce-b0
 */
const here = __dirname;
const H = join(here, 'instapay-ui-harness');
const ORDER = '0443fd79-1dc7-43e1-b8a1-461b36cb5f1d';
const API = `**/api/v1/payments/instapay/${ORDER}`;

const view = (proof: unknown = null) => ({
  success: true,
  data: {
    orderStatus: 'awaiting_payment_confirmation',
    paymentStatus: 'unpaid',
    instructions: {
      amountMinor: 326000,
      handle: 'qa-amelia-vb@instapay',
      accountName: 'Amelia Aurum QA',
      reference: 'ORD-TPO4LI-JYHE7',
      expiresAt: '2026-12-08T09:20:00.000Z',
    },
    proof,
  },
});
const draft = (extractionStatus: 'pending' | 'done') => ({
  id: '63ed046a-1bee-4826-a28c-fc8ad765f52d',
  kind: 'order',
  status: 'draft',
  extractionStatus,
  extracted:
    extractionStatus === 'done'
      ? {
          amountMinor: 114000,
          reference: null,
          transferDate: '2026-12-01',
          transferTime: null,
          payerName: null,
          payerAddress: null,
          payerMobile: null,
          payerBank: null,
          receiverName: null,
          receiverHandle: null,
          receiverMobile: null,
          note: null,
          direction: 'unknown',
          looksEdited: true,
          confidence: 0.9,
          receiverMatch: null,
        }
      : null,
  confidence: null,
  flags: [],
});
const json = (data: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(data),
});
const limited = {
  success: false,
  error: { code: 'RATE_LIMITED', message: 'Too many payment attempts, please wait.' },
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

let bundle = '';
test.beforeAll(async () => {
  const shims = join(H, 'shims.tsx');
  const out = await build({
    entryPoints: [join(H, 'entry.tsx')],
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'shell-shims',
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(@\/lib\/api|@ebda\/ui|.*contexts\/(LanguageContext|StoreContext)|.*hooks\/useLocalePrice)$/,
            },
            () => ({ path: shims })
          );
          b.onResolve({ filter: /^@\/lib\/format-date$/ }, () => ({
            path: join(here, '../../apps/web/src/lib/format-date.ts'),
          }));
        },
      },
    ],
    logLevel: 'silent',
  });
  bundle = out.outputFiles[0].text;
});

async function open(page: Page, routes: (p: Page) => Promise<void>) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('http://harness.test/', r =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="ar" dir="rtl"><body><div id="root"></div><script src="/app.js"></script></body></html>',
    })
  );
  await page.route('http://harness.test/app.js', r =>
    r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundle })
  );
  await routes(page);
  await page.goto('http://harness.test/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('instapay-card')).toBeVisible();
}

test('exact live data: upload 201, polls pending then done (114000 vs 326000, looksEdited) -> form, note, Send', async ({
  page,
}) => {
  let polls = 0;
  await open(page, async p => {
    await p.route(API, r => r.fulfill(json(view())));
    await p.route(`${API}/receipt`, r =>
      r.fulfill(json({ success: true, data: { receipt: draft('pending') } }, 201))
    );
    await p.route(`${API}/receipt/*`, r =>
      r.fulfill(
        json({ success: true, data: { receipt: draft(++polls >= 3 ? 'done' : 'pending') } })
      )
    );
  });
  await page
    .locator('#instapay-receipt-file')
    .setInputFiles({ name: 'qa-receipt.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('instapay-received')).toBeVisible();
  await expect(page.getByTestId('instapay-receipt-form')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'أرسل الإيصال' })).toBeVisible();
  await expect(page.getByTestId('instapay-amount-note')).toContainText('1,140');
  await expect(page.getByTestId('instapay-amount-note')).toContainText('3,260');
  expect(await page.locator('body').innerText()).not.toMatch(/متعدّل|مزيف|edited/);
});

test('the old limiter: every poll answers 429 -> "reading" for ~30 s, then the form appears for manual entry', async ({
  page,
}) => {
  await page.clock.install();
  await open(page, async p => {
    await p.route(API, r => r.fulfill(json(view())));
    await p.route(`${API}/receipt`, r =>
      r.fulfill(json({ success: true, data: { receipt: draft('pending') } }, 201))
    );
    await p.route(`${API}/receipt/*`, r => r.fulfill(json(limited, 429)));
  });
  await page
    .locator('#instapay-receipt-file')
    .setInputFiles({ name: 'qa-receipt.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('instapay-reading')).toBeVisible();
  await tick(page, 20_000);
  await expect(page.getByTestId('instapay-reading')).toBeVisible();
  await expect(page.getByTestId('instapay-receipt-form')).toHaveCount(0);
  await tick(page, 14_000);
  await expect(page.getByTestId('instapay-receipt-form')).toBeVisible();
  await expect(page.getByRole('button', { name: 'أرسل الإيصال' })).toBeVisible();
});

test('the old limiter on a reload: the transfer card answers 429 -> load error, no upload box, no form', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('http://harness.test/', r =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="ar" dir="rtl"><body><div id="root"></div><script src="/app.js"></script></body></html>',
    })
  );
  await page.route('http://harness.test/app.js', r =>
    r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundle })
  );
  await page.route(API, r => r.fulfill(json(limited, 429)));
  await page.goto('http://harness.test/', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('instapay-load-error')).toBeVisible();
  await expect(page.locator('#instapay-receipt-file')).toHaveCount(0);
});

/** Advance the page clock in 2 s steps, letting each poll's fetch answer before the next step. */
async function tick(page: Page, ms: number) {
  for (let t = 0; t < ms; t += 2_000) {
    await page.clock.runFor(2_000);
    await page.waitForTimeout(60);
  }
}
