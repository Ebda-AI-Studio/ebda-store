// TEST-ONLY render harness for the merchant onboarding steps (ADMIN-ONBOARD-1). Not part of the app or any build: production has no fixtures route.
// It drives a locally running admin dev server (`npx next dev -p 3057` in apps/admin) in a real browser and answers every API call the
// steps make from fixtures with Playwright request interception, so each step can be screenshotted without a backend.
//   node apps/admin/scripts/onboarding-harness.mjs --out <dir> [--base http://localhost:3057] [--tag before|after]
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const LOCALE_COOKIE = 'admin-lang';
const BASE = arg('--base', 'http://localhost:3057');
const OUT = arg('--out', './onboarding-shots');
const TAG = arg('--tag', 'shot');
mkdirSync(OUT, { recursive: true });

const USER = { id: 'u1', email: 'merchant@example.com', firstName: 'Mona', lastName: 'Adel', role: 'store_admin' };
const STORE = (over = {}) => ({
  id: 's1', name: 'Mona Atelier', slug: 'mona-atelier', status: 'inactive', template: 'qamar', look: null,
  host: 'mona-atelier.example.test', url: 'https://mona-atelier.example.test', planCode: null, ...over,
});
const BILLING = {
  billingInterval: 'monthly', pendingPlanCode: 'growth', nextRetryAt: null, dunningAttempts: 0, hasPaymentMethod: false, billedByPlatform: true, card: null,
  trialEndsAt: new Date(Date.now() + 14 * 864e5).toISOString(), nextCharge: null, trialCardMode: 'pay_at_trial_end', cardBilling: false, billingMethod: null, instapay: { available: true, handle: 'ebda', reference: null },
};
/** Server state per visible step (OnboardingState). */
const STATES = {
  store: { user: { email: USER.email, name: 'Mona Adel', emailVerified: true, phone: null }, store: null, productCount: 0, codEnabled: false, delivery: { mode: 'none' }, billing: null },
  template: { user: { email: USER.email, name: 'Mona Adel', emailVerified: true }, store: STORE(), productCount: 0, codEnabled: false, delivery: { mode: 'none' }, billing: null },
  product: { user: { email: USER.email, name: 'Mona Adel', emailVerified: true }, store: STORE({ look: 'qamar.atelier' }), productCount: 0, codEnabled: false, delivery: { mode: 'none' }, billing: null },
  payment: { user: { email: USER.email, name: 'Mona Adel', emailVerified: true }, store: STORE({ look: 'qamar.atelier' }), productCount: 2, codEnabled: false, delivery: { mode: 'none' }, billing: null },
  plan: { user: { email: USER.email, name: 'Mona Adel', emailVerified: true }, store: STORE({ look: 'qamar.atelier' }), productCount: 2, codEnabled: true, delivery: { mode: 'free' }, billing: BILLING },
  live: { user: { email: USER.email, name: 'Mona Adel', emailVerified: true }, store: STORE({ look: 'qamar.atelier' }), productCount: 2, codEnabled: true, delivery: { mode: 'free' }, billing: null },
};

// the admin calls the API cross-origin with credentials, so every answer (and the preflight) carries CORS headers for the page origin
const CORS = {
  'access-control-allow-origin': BASE,
  'access-control-allow-credentials': 'true',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
};
const ok = data => ({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ success: true, data }) });

export async function mount(page, step) {
  if (process.env.HARNESS_LOG) {
    page.on('request', r => !r.url().includes('/_next/') && console.log('REQ', r.method(), r.url().slice(0, 100)));
    page.on('pageerror', e => console.log('PAGEERROR', String(e).slice(0, 300)));
    page.on('console', m => m.type() === 'error' && console.log('CONSOLE', m.text().slice(0, 300)));
    page.on('requestfailed', r => console.log('FAIL', r.url().slice(0, 100), r.failure()?.errorText));
  }
  await page.context().addCookies([{ name: 'ebda-session', value: '1', url: BASE }]);
  await page.route('http://localhost:4000/**', route => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    if (process.env.HARNESS_LOG) console.log(route.request().method(), p);
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (p.endsWith('/auth/me')) return route.fulfill(ok({ user: USER }));
    if (p.endsWith('/auth/refresh')) return route.fulfill(ok({ user: USER, csrfToken: 'x' }));
    if (p.endsWith('/onboarding/state')) return route.fulfill(ok(STATES[step]));
    if (p.endsWith('/go-live')) return route.fulfill(ok({ store: { id: 's1', name: 'Mona Atelier', host: 'mona-atelier.example.test', url: 'https://mona-atelier.example.test' } }));
    if (p.includes('/onboarding/slug')) return route.fulfill(ok({ available: true, slug: 'mona-atelier', host: 'mona-atelier.example.test' }));
    return route.fulfill(ok({}));
  });
  await page.goto(`${BASE}/onboarding`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' });
  for (const width of [390, 1280]) for (const lang of ['en', 'ar']) for (const step of [...Object.keys(STATES), 'live-done']) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, locale: lang, bypassCSP: true });
    await ctx.addCookies([{ name: LOCALE_COOKIE, value: lang, url: BASE }]);
    const page = await ctx.newPage();
    await mount(page, step === 'live-done' ? 'live' : step);
    if (step === 'live-done') {
      await page.getByRole('button', { name: /^(Publish my store|انشر متجري)$/ }).click();
      await page.waitForTimeout(600);
    }
    if (process.env.HARNESS_LOG) console.log(step, lang, await page.evaluate(() => document.documentElement.lang + ' | ' + document.body.innerText.slice(0, 100).replace(/\n/g, ' / ')));
    await page.screenshot({ path: `${OUT}/${TAG}-${step}-${lang}-${width}.png`, fullPage: true });
    await ctx.close();
  }
  await browser.close();
}
