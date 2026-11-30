import { test, expect, type Page } from '@playwright/test';
import { measureTapTargets, MIN_TAP, type TapFinding } from './measure';

/**
 * Tap-target guard. One test per pack x locale x width; each walks the shopper pages and fails on any interactive
 * element with a measured hit area under 44 px, unless it is on ALLOW (named reason) or is structurally exempt
 * (an inline text link in running copy, decided in measure.ts).
 */
const PACKS = {
  qamar: 'storedemo',
  souq: 'storedemo-souq',
  jasmine: 'storedemo-jasmine',
  lamma: 'storedemo-lamma',
  dahab: 'storedemo-dahab',
} as const;
const PORT = process.env.TAP_PORT ?? '3400';
/** 390 is the guarded phone width for every pack; 500 (the width of the live finding) runs on the two packs with the most distinct chrome. */
const WIDTHS_FOR = (pack: string) => (pack === 'qamar' || pack === 'dahab' ? [390, 500] : [390]);
/** Pack-independent pages (forms, legal, content) are walked on two packs only: their markup does not change per pack. */
const SHARED_PAGES_ON = new Set(['qamar', 'dahab']);
const LOCALES = ['en', 'ar'] as const;

/** Explicit exceptions. Every entry has a named reason; `match` is tested against `label | path`. */
export const ALLOW: Array<{ match: RegExp; reason: string }> = [
  {
    match: /Customize/,
    reason:
      'cookie-consent banner copy button: consent code is outside this change (owner rule: presentation fixes only, no consent code)',
  },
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
          isMobile: true,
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
        const page = await ctx.newPage();
        const origin = `http://${host}.localhost:${PORT}`;
        const failures: string[] = [];
        const check = async (name: string) => {
          const found: TapFinding[] = await measureTapTargets(page);
          for (const f of found) {
            if (f.exempt) continue;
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

        // cart + checkout with one line in it
        await go(products[0] ?? '/products');
        const add = page
          .locator('button', { hasText: /add to cart|أضف إلى السلة|اضف للسلة|أضف للسلة/i })
          .first();
        if (await add.count()) {
          await add.click().catch(() => undefined);
          await page.waitForTimeout(1500);
          await check('product after add to cart (drawer / toast)');
        }
        await go('/cart');
        await check('cart');
        await go('/checkout');
        await check('checkout');

        // mobile menu open
        await go('/');
        const menu = page
          .locator('button[aria-label*="menu" i], button[aria-label*="القائمة"]')
          .first();
        if (await menu.count()) {
          await menu.click().catch(() => undefined);
          await page.waitForTimeout(700);
          await check('home + mobile menu open');
        }
        await ctx.close();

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
