import { test, expect, type Page } from '@playwright/test';
import { countTapTargets, measureTapTargets, MIN_TAP, type TapFinding } from './measure';
import { partPicker } from './part';
import { CONSENT_BAR_MAX_VIEWPORT_SHARE } from '../../packages/shared/src/tracking/consent-ui';

/** Asked exactly once per case, right before the case is declared: is it in this run's part? */
const inThisPart = partPicker(process.env.TAP_PART);

/**
 * Tap-target guard. One test per pack x locale x width; each walks the shopper pages and fails on any interactive
 * element with a measured hit area under 44 px, unless it is on ALLOW (named reason, empty today) or is structurally exempt
 * (an <a> inside a <p> of prose, decided in measure.ts; consent controls never; every exempted element is printed).
 */
const PACKS = {
  qamar: 'storedemo',
  souq: 'storedemo-souq',
  jasmine: 'storedemo-jasmine',
  lamma: 'storedemo-lamma',
  dahab: 'storedemo-dahab',
} as const;
const PORT = process.env.TAP_PORT ?? '3400';
/** 390 is the guarded phone width and 1280 the guarded desktop width for every pack; 500 (the width of the live finding) runs on the two packs with the most distinct chrome. */
const WIDTHS_FOR = (pack: string) =>
  pack === 'qamar' || pack === 'dahab' ? [390, 500, 1280] : [390, 1280];
/** Pack-independent pages (forms, legal, content) are walked on two packs only: their markup does not change per pack. */
const SHARED_PAGES_ON = new Set(['qamar', 'dahab']);
const LOCALES = ['en', 'ar'] as const;

/** Explicit exceptions. Every entry has a named reason; `match` is tested against `label | path`. */
export const ALLOW: Array<{ match: RegExp; reason: string }> = [
  // Deliberately empty for consent controls: the cookie banner and preferences modal are held to 44 px like everything else.
];

async function fixtureLinks(page: Page, host: string): Promise<string[]> {
  const res = await page.goto(`http://${host}.localhost:${PORT}/products`, { waitUntil: 'load' });
  expect(res, '/products: no response').not.toBeNull();
  expect(res!.status(), `/products did not render (HTTP ${res!.status()})`).toBeLessThan(400);
  await page.waitForTimeout(2500);
  const hrefs = await page.$$eval('a[href*="/products/"]', as =>
    Array.from(new Set(as.map(a => (a as HTMLAnchorElement).getAttribute('href') || ''))).filter(
      h => /^\/products\/[^/?#]+$/.test(h.replace(/^\/(ar|en)/, ''))
    )
  );
  const picks = [hrefs[0], hrefs[Math.floor(hrefs.length / 2)], hrefs[hrefs.length - 1]];
  return Array.from(new Set(picks.filter(Boolean)));
}

for (const [pack, host] of Object.entries(PACKS)) {
  for (const locale of LOCALES) {
    for (const width of WIDTHS_FOR(pack)) {
      if (!inThisPart()) continue;
      test(`${pack} ${locale} ${width}px: every tap target is at least ${MIN_TAP}px`, async ({
        browser,
      }) => {
        const ctx = await browser.newContext({
          viewport: { width, height: 844 },
          // Phone widths are touch (`pointer: coarse`); 1280 is a desktop mouse (`pointer: fine`). A touch-emulated desktop
          // context matched the coarse-pointer rules and hid every desktop-only height (footer links measured 28 px live).
          hasTouch: width < 768,
          isMobile: width < 768,
          locale: locale === 'ar' ? 'ar-EG' : 'en-US',
        });
        await ctx.addCookies([
          { name: 'force-language', value: locale, url: `http://${host}.localhost:${PORT}` },
        ]);
        // The demo showroom warms its sibling looks with background GETs of the same page (`?look=`); they only slow a
        // local run, so they are dropped. Document navigations are untouched.
        await ctx.route(/[?&]look=/, route =>
          route.request().resourceType() === 'fetch' ? route.abort() : route.continue()
        );
        // `next dev` paints its own indicator (<nextjs-portal>, bottom-left) over the page; it is not shopper UI and, over the
        // English cookie links on a phone, it swallows their clicks. Hidden for the measurement only.
        await ctx.addInitScript(() => {
          const hide = () => {
            const st = document.createElement('style');
            st.textContent = 'nextjs-portal{display:none !important}';
            document.documentElement.appendChild(st);
          };
          if (document.documentElement) hide();
          else document.addEventListener('DOMContentLoaded', hide);
        });
        const page = await ctx.newPage();
        const origin = `http://${host}.localhost:${PORT}`;
        const failures: string[] = [];
        const exempted: string[] = [];
        const check = async (name: string) => {
          // A page with no rendered control was not measured at all: zero offenders there is a blank page, not a pass.
          const controls = await countTapTargets(page);
          expect(
            controls,
            `${name}: measured 0 controls (a blank page passes silently)`
          ).toBeGreaterThan(0);
          const found: TapFinding[] = await measureTapTargets(page);
          for (const f of found) {
            if (f.exempt) {
              exempted.push(`${name}: ${f.label} | ${f.path}`);
              continue;
            }
            const hay = `${f.label} | ${f.path}`;
            if (ALLOW.some(a => a.match.test(hay))) continue;
            failures.push(
              `${name}: ${f.hitWidth}x${f.hitHeight} (box ${f.width}x${f.height}) ${hay}`
            );
          }
        };
        const go = async (path: string) => {
          // A page that does not render is a failure, never a skip: a 4xx/5xx would otherwise measure an error page's 3 links.
          const res = await page.goto(`${origin}${path}`, { waitUntil: 'load' });
          expect(res, `${path}: no response`).not.toBeNull();
          expect(res!.status(), `${path} did not render (HTTP ${res!.status()})`).toBeLessThan(400);
          await page.waitForTimeout(2500);
          // A 200 that is only an error shell or an empty page would "pass" with no offenders: every page must show content.
          const shown = await page.evaluate(
            () =>
              ((document.querySelector('main') ?? document.body) as HTMLElement).innerText.trim()
                .length
          );
          expect(shown, `${path}: the page rendered no content`).toBeGreaterThan(40);
        };

        const products = await fixtureLinks(page, host);
        expect(
          products.length,
          'no product fixture links found: the seed is broken, not the page'
        ).toBeGreaterThan(0);
        const corePages: Array<[string, string]> = [
          ['home', '/'],
          ['products', '/products'],
          ['categories', '/categories'],
          ...products.map((p, i) => [`product#${i + 1} ${p}`, p] as [string, string]),
        ];
        const sharedPages: Array<[string, string]> = [
          ['about', '/about'],
          ['contact', '/contact'],
          ['faq', '/faq'],
          ['search', '/search?q=a'],
          ['login', '/auth/login'],
          ['register', '/auth/register'],
          ['forgot-password', '/auth/forgot-password'],
          ['blog', '/blog'],
          ['compare', '/compare'],
          ['locations', '/locations'],
          ['returns', '/returns'],
          ['shipping', '/shipping'],
          ['privacy', '/privacy'],
          ['terms', '/terms'],
        ];
        for (const [name, path] of SHARED_PAGES_ON.has(pack)
          ? [...corePages, ...sharedPages]
          : corePages) {
          await go(path);
          if (name.startsWith('product#')) {
            // The controls only a merchant store has (seed-fixtures.sql gives the showrooms a WhatsApp number and curated
            // cross-sell). If they are not on the page the guard has stopped covering them: fail, do not pass quietly.
            expect(
              await page.locator('[data-testid="wa-me-product"]').count(),
              `${name}: "Ask or share on WhatsApp" is missing (fixture or WhatsApp gate broke)`
            ).toBeGreaterThan(0);
            expect(
              await page
                .locator('main button', { hasText: /add all to cart|أضف الكل إلى السلة/i })
                .count(),
              `${name}: "Add all to cart" (frequently bought together) is missing (fixture or recommendation API broke)`
            ).toBeGreaterThan(0);
          }
          await check(name);
        }

        // cookie preferences modal (opened from the banner's Customize control): toggle, cancel, save, close
        await go('/');
        const customize = page.locator('[data-consent="customize"]').first();
        expect(
          await customize.count(),
          'cookie banner Customize control not found on home'
        ).toBeGreaterThan(0);
        await customize.click();
        await page.waitForTimeout(700);
        await check('cookie preferences modal');

        // Bundles (controls that only exist where a store sells bundles; seed-fixtures.sql gives every showroom 'tap-bundle').
        // The listing card's Add to Cart (TAP-BUNDLE-1), then the detail page. The bundle stays in the cart for the cart walk below,
        // so BundleLine's remove button is measured too. A missing card or button fails: the guard has stopped covering it.
        await go('/bundles');
        expect(
          await page.locator('a[href*="/bundles/"]').count(),
          '/bundles: no bundle card (fixture broke)'
        ).toBeGreaterThan(0);
        await check('bundles');
        await go('/bundles/tap-bundle');
        await check('bundle detail');

        // InstaPay payment step (checkout success with instapay=1): InstapayCard's copy buttons and the receipt uploader. The
        // seeded showrooms have no InstaPay order, so ONLY the instructions endpoint is answered here (a fixed order id, no data
        // written); the card itself is the real component. The guard fails when the card does not render.
        const orderId = '00000000-0000-4000-8000-0000000000a1';
        await page.route(`**/payments/instapay/${orderId}`, async route => {
          const reqHeaders = route.request().headers();
          const cors = {
            'access-control-allow-origin': reqHeaders['origin'] ?? origin,
            'access-control-allow-credentials': 'true',
            'access-control-allow-headers': reqHeaders['access-control-request-headers'] ?? '*',
            'access-control-allow-methods': 'GET,OPTIONS',
            vary: 'Origin',
          };
          if (route.request().method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: cors });
            return;
          }
          await route.fulfill({
            status: 200,
            headers: cors,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                orderStatus: 'awaiting_payment_confirmation',
                paymentStatus: 'unpaid',
                proof: null,
                instructions: {
                  kind: 'manual-instructions',
                  method: 'instapay',
                  handle: 'shop@instapay',
                  phone: '+201000000000',
                  accountName: 'Example Shop',
                  amountMinor: 125000,
                  currency: 'EGP',
                  reference: 'ORD-1001',
                  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
                },
              },
            }),
          });
        });
        await go(`/checkout/success?orderId=${orderId}&instapay=1`);
        await page.locator('[data-testid="instapay-card"]').waitFor({ timeout: 20_000 });
        expect(
          await page.locator('[data-testid="instapay-card"] button').count(),
          'InstaPay card has no copy buttons (fixture broke)'
        ).toBeGreaterThan(0);
        await check('instapay payment step');

        // cart + checkout with one line in it
        await go(products[0] ?? '/products');
        const add = page
          .locator('button', {
            hasText:
              /add to cart|add to bag|أضف إلى السلة|اضف للسلة|أضف للسلة|إضافة للسلة|أضف إلى الحقيبة/i,
          })
          .first();
        expect(
          await add.count(),
          'add-to-cart button not found on the product page'
        ).toBeGreaterThan(0);
        // centre it first: on a phone the (taller, English) cookie bar can sit over an element at the viewport edge, and an
        // actionability wait on a covered button never ends.
        await add.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await add.click({ timeout: 20_000 });
        await page.waitForTimeout(1500);
        await check('product after add to cart (drawer / toast)');
        // Bundle into the same cart (after the product line: an earlier add did not survive to the cart page).
        await go('/bundles');
        const bundleAdd = page
          .locator('main button', {
            hasText: /add to cart|أضف إلى السلة|اضف للسلة|أضف للسلة|إضافة للسلة/i,
          })
          .first();
        expect(
          await bundleAdd.count(),
          '/bundles: no Add to Cart on a bundle card'
        ).toBeGreaterThan(0);
        await bundleAdd.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await bundleAdd.click({ timeout: 20_000 });
        await page.waitForTimeout(1500);
        await check('bundles after add to cart');
        await go('/cart');
        // The bundle added above must be in the cart: its remove button (BundleLine) is a control this guard owns.
        expect(
          await page
            .locator('button[aria-label="Remove bundle"], button[aria-label="إزالة الباقة"]')
            .count(),
          'cart: no bundle line (the bundle add-to-cart or its fixture broke)'
        ).toBeGreaterThan(0);
        await check('cart');
        await go('/checkout');
        await check('checkout');

        // mobile menu open
        await go('/');
        const menu = page
          .locator('button[aria-label*="menu" i], button[aria-label*="القائمة"]')
          .first();
        if (width < 768) {
          expect(await menu.count(), 'mobile menu button not found').toBeGreaterThan(0);
          await menu.click();
          await page.waitForTimeout(700);
          await check('home + mobile menu open');
        }
        await ctx.close();
        // The structural exemption (an <a> inside a <p> of prose, never a consent control) is printed so it cannot silently grow.
        console.log(
          `[${pack} ${locale} ${width}] exempt prose links: ${exempted.length}${exempted.length ? `\n  ${Array.from(new Set(exempted)).join('\n  ')}` : ''}`
        );

        if (process.env.TAP_REPORT) {
          console.log(
            `\n[${pack} ${locale} ${width}] ${failures.length} under ${MIN_TAP}px\n  ${failures.join('\n  ')}`
          );
          return;
        }
        expect(
          failures,
          `interactive elements under ${MIN_TAP}px:\n${failures.join('\n')}`
        ).toEqual([]);
      });
    }
  }
}

/**
 * Render-height budget of the cookie bar (COOKIE-UI-1, CONSENT_BAR_MAX_VIEWPORT_SHARE = 12%). The bar carries four real 44 px
 * controls on one row, so the budget is only kept by layout: this measures the RENDERED bar at 390 px wide on a 390x844 phone,
 * in both locales and on every pack, and fails when it is taller than the share of the viewport height.
 */
const BAR_VIEWPORTS = [
  { width: 390, height: 844, packs: Object.keys(PACKS) },
  // Short phones (register row 805): the bar is one component on every pack, so two packs cover the narrow widths.
  { width: 360, height: 800, packs: ['qamar', 'dahab'] },
  { width: 320, height: 568, packs: ['qamar', 'dahab'] },
];
/**
 * Short viewports cannot keep a pure percentage: the bar carries a 44 px control row plus two lines of text, border and padding (about
 * 96 px; at 360x800 the 12% share is exactly 96 px, at 320x568 it is 68 px, below what one text line plus the 44 px row can ever be). The
 * budget is therefore the larger of the share and this floor; the 12% still governs every phone tall enough for it (390x844 -> 101 px).
 */
const BAR_MIN_BUDGET_PX = 100;
for (const vp of BAR_VIEWPORTS) {
  const viewport = { width: vp.width, height: vp.height };
  const budget = Math.max(viewport.height * CONSENT_BAR_MAX_VIEWPORT_SHARE, BAR_MIN_BUDGET_PX);
  for (const pack of vp.packs) {
    const host = PACKS[pack as keyof typeof PACKS];
    for (const locale of LOCALES) {
      if (!inThisPart()) continue;
      test(`${pack} ${locale} ${vp.width}x${vp.height}: cookie bar is at most ${budget.toFixed(0)}px (${CONSENT_BAR_MAX_VIEWPORT_SHARE * 100}% of the height, floor ${BAR_MIN_BUDGET_PX}px)`, async ({
        browser,
      }) => {
        const origin = `http://${host}.localhost:${PORT}`;
        const ctx = await browser.newContext({
          viewport,
          hasTouch: true,
          isMobile: true,
          locale: locale === 'ar' ? 'ar-EG' : 'en-US',
        });
        await ctx.addCookies([{ name: 'force-language', value: locale, url: origin }]);
        const page = await ctx.newPage();
        await page.goto(`${origin}/`, { waitUntil: 'load' });
        const bar = page.locator('[data-cookie-banner]');
        await bar.waitFor({ state: 'visible', timeout: 30_000 });
        await page.waitForTimeout(1500);
        const box = await bar.boundingBox();
        expect(box, 'cookie bar has no rendered box').not.toBeNull();
        console.log(
          `[${pack} ${locale} ${vp.width}x${vp.height}] cookie bar ${Math.round(box!.height * 10) / 10}px of ${budget.toFixed(1)}px budget (${((box!.height / viewport.height) * 100).toFixed(1)}%)`
        );
        expect(
          box!.height,
          `cookie bar is ${box!.height}px tall, over ${budget.toFixed(1)}px at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(budget);
        await ctx.close();
      });
    }
  }
}
