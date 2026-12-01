import { test, expect, type Page } from '@playwright/test';
import { measureTapTargets, MIN_TAP, type TapFinding } from './measure';
import { CONSENT_BAR_MAX_VIEWPORT_SHARE } from '../../packages/shared/src/tracking/consent-ui';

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
  await page.goto(`http://${host}.localhost:${PORT}/products`, { waitUntil: 'load' });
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
      test(`${pack} ${locale} ${width}px: every tap target is at least ${MIN_TAP}px`, async ({
        browser,
      }) => {
        const ctx = await browser.newContext({
          viewport: { width, height: 844 },
          hasTouch: true,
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
          await page.goto(`${origin}${path}`, { waitUntil: 'load' });
          await page.waitForTimeout(2500);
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
        await go('/cart');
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
const BAR_VIEWPORT = { width: 390, height: 844 };
for (const [pack, host] of Object.entries(PACKS)) {
  for (const locale of LOCALES) {
    test(`${pack} ${locale} 390px: cookie bar is at most ${CONSENT_BAR_MAX_VIEWPORT_SHARE * 100}% of the viewport height`, async ({
      browser,
    }) => {
      const origin = `http://${host}.localhost:${PORT}`;
      const ctx = await browser.newContext({
        viewport: BAR_VIEWPORT,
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
      const budget = BAR_VIEWPORT.height * CONSENT_BAR_MAX_VIEWPORT_SHARE;
      console.log(
        `[${pack} ${locale} 390] cookie bar ${Math.round(box!.height * 10) / 10}px of ${budget.toFixed(1)}px budget (${((box!.height / BAR_VIEWPORT.height) * 100).toFixed(1)}%)`
      );
      expect(
        box!.height,
        `cookie bar is ${box!.height}px tall, over ${budget.toFixed(1)}px (${CONSENT_BAR_MAX_VIEWPORT_SHARE * 100}% of ${BAR_VIEWPORT.height})`
      ).toBeLessThanOrEqual(budget);
      await ctx.close();
    });
  }
}
