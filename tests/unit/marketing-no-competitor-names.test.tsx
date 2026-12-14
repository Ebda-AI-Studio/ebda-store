import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Home } from '../../apps/marketing/src/components/Home';
import { Header } from '../../apps/marketing/src/components/Header';
import { Footer } from '../../apps/marketing/src/components/Footer';
import { CompareHub } from '../../apps/marketing/src/components/CompareHub';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';
import { COPY } from '../../apps/marketing/src/lib/content';
import { COMPARE_PAGES, SITE_PAGES, pagePath } from '../../apps/marketing/src/lib/site';

const ROOT = path.resolve(__dirname, '../..');
/** Competitor names (Ruling COMPARE-OFF-MAIN-1). Arabic «سلة» also means "cart", so only platform phrasing is matched. */
const NAMES =
  /shopify|salla|zid\b|wuilt|youcan|easyorders|expandcart|woocommerce|شوبيفاي|ويلت|يوكان|إيزي أوردرز|إكسباند كارت|(?<![ء-ي])زد(?![ء-ي])|(?:منصة|مقابل|وسلة|بين) سلة|سلة وزد/i;

/** COMPARE-OFF-MAIN-1 (Ahmad 2026-12-07): comparisons live on their own page; the main site names no other platform. */
describe('no competitor name or comparison on the main site', () => {
  for (const l of ['ar', 'en'] as const) {
    it(`${l}: the rendered home, header and footer name no competitor and link no comparison`, () => {
      for (const [what, html] of [
        ['home', renderToStaticMarkup(<Home locale={l} />)],
        ['header', renderToStaticMarkup(<Header locale={l} page="" />)],
        ['footer', renderToStaticMarkup(<Footer locale={l} page="" />)],
      ] as const) {
        expect(html, `${l} ${what} names`).not.toMatch(NAMES);
        expect(html, `${l} ${what} links`).not.toMatch(/\/compare/);
      }
    });
    it(`${l}: no copy line states what other platforms charge`, () => {
      const home = renderToStaticMarkup(<Home locale={l} />);
      expect(home).not.toMatch(/some platforms|منصات بتاخد|50 ألف جنيه|50,000 EGP/);
      expect(JSON.stringify(COPY[l].faq)).not.toMatch(NAMES);
    });
    it(`${l}: the features page links the hub once and names nobody`, () => {
      const html = renderToStaticMarkup(<FeaturesPage locale={l} />);
      const hub = pagePath(l, 'compare');
      expect(html.match(new RegExp(`href="${hub}/?"`, 'g'))).toHaveLength(1);
      expect(html).not.toMatch(NAMES);
      expect(html).not.toMatch(/\/compare\/[a-z]/);
    });
    it(`${l}: the hub lists the six comparisons (names are allowed there)`, () => {
      const html = renderToStaticMarkup(<CompareHub locale={l} />);
      for (const p of COMPARE_PAGES) expect(html).toContain(`href="${pagePath(l, p)}`);
    });
  }
  it('the hub is a site page, so the sitemap and the redirects cover it', () => {
    expect(SITE_PAGES).toContain('compare');
    const rules = readFileSync(path.join(ROOT, 'apps/marketing/public/_redirects'), 'utf8');
    expect(rules).toMatch(/^\/compare \/compare\/ 308$/m);
    expect(rules).toMatch(/^\/en\/compare \/en\/compare\/ 308$/m);
  });
  it('the search index leaves comparison pages out of the typeahead', () => {
    const src = readFileSync(path.join(ROOT, 'apps/marketing/scripts/build-search.mjs'), 'utf8');
    expect(src).toMatch(/compare\\\//);
  });
  it('llms.txt links the hub and not each comparison; its home summary names no competitor', () => {
    const t = readFileSync(path.join(ROOT, 'apps/marketing/public/llms.txt'), 'utf8');
    expect(t).toContain('https://ebda.app/en/compare/');
    expect(t).not.toMatch(/compare\/[a-z]/);
    expect(t).not.toMatch(NAMES);
  });
});
