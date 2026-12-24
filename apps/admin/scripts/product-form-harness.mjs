// TEST-ONLY render harness for the quick-create product form (row 816). Not part of the app or any build.
// Drives a local admin dev server (`npx next dev -p 3057` in apps/admin) in real Chrome at 390 px, answers every API call from fixtures.
// The store's content language is Arabic, so the Arabic name field is the FIRST field in both admin languages: the English admin used to
// show Arabic placeholder text in it.
//   node apps/admin/scripts/product-form-harness.mjs --out <dir> --tag before|after [--base http://localhost:3057]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const BASE = arg('--base', 'http://localhost:3057');
const OUT = arg('--out', './product-form-shots');
const TAG = arg('--tag', 'shot');
mkdirSync(OUT, { recursive: true });

const USER = { id: 'u1', email: 'merchant@example.com', firstName: 'Mona', lastName: 'Adel', role: 'store_admin' };
const STORE = { id: 's1', name: 'Mona Atelier', slug: 'mona-atelier', status: 'active', template: 'qamar', look: 'qamar.atelier', settings: { defaultLanguage: 'ar' } };
const CORS = {
  'access-control-allow-origin': BASE,
  'access-control-allow-credentials': 'true',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
};
const ok = data => ({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ success: true, data }) });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' });
for (const lang of ['en', 'ar']) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: lang, bypassCSP: true });
  await ctx.addCookies([
    { name: 'admin-lang', value: lang, url: BASE },
    { name: 'ebda-session', value: '1', url: BASE },
  ]);
  const page = await ctx.newPage();
  await page.route('http://localhost:4000/**', route => {
    const p = new URL(route.request().url()).pathname;
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (p.endsWith('/auth/me')) return route.fulfill(ok({ user: USER }));
    if (p.endsWith('/auth/refresh')) return route.fulfill(ok({ user: USER, csrfToken: 'x' }));
    if (p.includes('/categories')) return route.fulfill(ok({ categories: [] }));
    if (p === '/api/v1/admin/stores/s1' || p === '/api/v1/stores/s1') return route.fulfill(ok({ store: STORE }));
    return route.fulfill(ok({}));
  });
  await page.goto(`${BASE}/stores/s1/products/new`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/${TAG}-product-form-${lang}-390.png`, fullPage: true });
  if (process.env.HARNESS_LOG) console.log(lang, await page.locator('input').evaluateAll(i => i.slice(0, 3).map(x => x.placeholder)));
  await ctx.close();
}
await browser.close();
