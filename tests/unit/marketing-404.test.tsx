/**
 * 404-1: ebda.app's own 404 page (static export, served by Workers Static Assets with status 404): noindex,
 * the live search box in both languages (sources: marketing + help + docs), a product-grouped site map of
 * the live products only, the tappable demo phone, no orange. The HTTP 404 status and the
 * live typeahead are asserted against the BUILT site by apps/marketing/scripts/search-check.mjs.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BRAND } from '../../packages/shared/src/brand/index';
import { SITE_PAGES } from '../../apps/marketing/src/lib/site';
import sitemap from '../../apps/marketing/src/app/sitemap';
import { NOT_FOUND_ROUTE, publicPageFiles, routeFiles } from './helpers/marketing-public-pages';

vi.mock('../../apps/marketing/src/app/globals.css', () => ({}));
// RootShell loads its fonts through next/font, which only exists inside the Next compiler.
vi.mock('next/font/google', () => {
  const font = () => ({ className: '', variable: '', style: {} });
  return { Geist: font, Geist_Mono: font, IBM_Plex_Sans_Arabic: font, IBM_Plex_Mono: font };
});

const { default: NotFound, metadata } =
  await import('../../apps/marketing/src/app/global-not-found');

const en = await import('../../apps/marketing/src/app/(en)/en/not-found-page/page');

const PAGES = [
  {
    lang: 'ar',
    html: renderToStaticMarkup(<NotFound />),
    meta: metadata,
    line: 'الصفحة اللي بتدوّر عليها مش موجودة.',
    products: ['ابدأ ستور', 'ابدأ شات'],
    cta: '>افتح متجرك<',
    otherCta: '>Open your store<',
  },
  {
    lang: 'en',
    html: renderToStaticMarkup(<en.default />),
    meta: en.metadata,
    line: 'The page you&#x27;re looking for can&#x27;t be found.',
    products: ['Ebda Store', 'Ebda Chat'],
    cta: '>Open your store<',
    otherCta: '>افتح متجرك<',
  },
] as const;

describe('the English 404 is a route file, but not a public page', () => {
  it('exists once, is left out of the public page list, and has no address in the sitemap', () => {
    const left = routeFiles().filter(f => !publicPageFiles().includes(f));
    expect(left.map(f => f.split('/src/app/')[1])).toEqual([NOT_FOUND_ROUTE]);
    expect(SITE_PAGES.join(' ')).not.toContain('not-found');
    expect(
      sitemap()
        .map(e => e.url)
        .join(' ')
    ).not.toContain('not-found');
    // empty, not missing: a missing one takes over the English home's canonical and language links
    expect(en.metadata.alternates).toEqual({});
  });
});

describe.each(PAGES)('marketing 404 ($lang)', ({ lang, html, meta, line, products, ...w }) => {
  it('is noindex', () => {
    expect(meta.robots).toMatchObject({ index: false });
  });

  it('speaks one language, with one search form wired to the live sources', () => {
    expect(html).toContain(line);
    expect(html).not.toContain(PAGES.find(p => p.lang !== lang)!.line);
    expect(html).toContain(w.cta);
    expect(html).not.toContain(w.otherCta);
    expect((html.match(/role="search"/g) ?? []).length).toBe(3); // header, the phone Menu, the page
    expect((html.match(/type="search"/g) ?? []).length).toBe(3);
    for (const src of [
      `/search-index.${lang}.json`,
      `https://help.ebda.app/search-index.${lang}.json`,
      'https://docs.ebda.app/search-index.en.json',
    ])
      expect(html).toContain(src);
  });

  it('maps the site by product, the live ones only: Ebda Chat linked, no coming-soon product (SITES-NO-CRM-ERP-1)', () => {
    for (const label of products) expect(html).toContain(label);
    for (const p of BRAND.comingProducts) {
      expect(html).not.toContain(p.nameAr);
      expect(html).not.toContain(p.nameEn);
    }
    expect(html).not.toMatch(/قريبًا|Coming soon/);
    expect(html).not.toMatch(/<a [^>]*>Ebda (CRM|ERP|WhatsApp)<\/a>/);
    // content audit C1: Ebda Chat is live at wa.ebda.app, linked, and never inside a coming-soon item
    expect(html).toContain('href="https://chat.ebda.app/"');
    expect(html).not.toMatch(/(Ebda Chat|ابدأ شات)(<!-- -->|\s)*<b>\s*(Coming soon|قريبًا)/);
    for (const href of [
      'https://help.ebda.app',
      'https://docs.ebda.app',
      'https://status.ebda.app',
    ]) {
      expect(html).toContain(`href="${href}`);
    }
  });

  it('has a tappable demo phone that links to a live demo store, and no orange', () => {
    expect(html).toMatch(
      /<a [^>]*href="https:\/\/storedemo-souq\.myebda\.com\/[^>]*class="nf-phone"|<a [^>]*class="nf-phone"[^>]*href="https:\/\/storedemo-souq\.myebda\.com\//
    );
    expect(html.toLowerCase()).not.toMatch(/#ff6e01|orange/);
  });

  it('its WhatsApp message says it comes from the site, not from the home page', () => {
    const sent = [...html.matchAll(/href="https:\/\/wa\.me\/\d+\?text=([^"]+)"/g)].map(m =>
      decodeURIComponent(m[1])
    );
    expect(sent.length).toBeGreaterThan(0);
    for (const m of sent) expect(m).toContain(lang === 'ar' ? '(من الموقع)' : '(from the site)');
  });
});

describe('marketing 404: tap targets', () => {
  const css = readFileSync(
    path.resolve(__dirname, '../../apps/marketing/src/app/not-found.css'),
    'utf8'
  );
  it('the links are 44px rows and the phone search field keeps its height', () => {
    expect(css).toMatch(/\n\.nf-map a \{[^}]*min-height: 44px;/);
    // stacked on a phone, the field's flex: 1 would replace its 52px height
    const phone = css.match(/@media \(max-width: 520px\) \{\s*\.nf-search \{[\s\S]*?\n\}/)?.[0];
    expect(phone).toMatch(/\.nf-search input \{\s*flex: none;/);
  });
});
