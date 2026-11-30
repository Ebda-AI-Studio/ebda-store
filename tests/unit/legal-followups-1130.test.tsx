// @vitest-environment jsdom
/**
 * LEGAL-FINAL-1130 follow-ups: (1) /cookies exists on ebda.app and on every storefront, is linked from the footers and
 * from both cookie bars, and lists the cookies the code really sets; (2) a merchant-disabled About page leaves the
 * storefront sitemap (it answers 410 like the policies); (3) docs/privacy/data-map.md no longer says Neon for live data.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';

const ctx = vi.hoisted(() => ({ language: 'en' as 'en' | 'ar', host: 'cookies-a.example' }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/cookies',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (k: string) => (k === 'x-store-domain' ? ctx.host : null) }),
}));
vi.mock('../../apps/web/src/lib/api', () => ({
  API_URL: 'https://api.test',
  api: { get: () => Promise.resolve({ success: false }) },
}));
vi.mock('../../apps/web/src/components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/web/src/components/StoreLink', () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock('../../apps/web/src/components/CookiePreferencesLink', () => ({
  CookiePreferencesLink: ({ className }: { className?: string }) => (
    <button type="button" className={className} data-prefs="">
      prefs
    </button>
  ),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's', name: 'Shop', timezone: 'Africa/Cairo' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', () => ({
  translations: {},
  useLanguage: () => ({
    language: ctx.language,
    isRtl: ctx.language === 'ar',
    t: (en: string, ar: string) => (ctx.language === 'ar' ? ar : en),
  }),
}));

import CookiesClient from '../../apps/web/src/app/cookies/CookiesClient';
import sitemapWeb from '../../apps/web/src/app/sitemap';
import sitemapMarketing from '../../apps/marketing/src/app/sitemap';
import { LegalPage } from '../../apps/marketing/src/components/LegalPage';
import { COPY } from '../../apps/marketing/src/lib/content';
import { LEGAL_EXTRA_SLUGS, pagePath } from '../../apps/marketing/src/lib/site';
import { siteFooter } from '../../packages/shared/src/brand';
import {
  EBDA_CONSENT_COOKIE,
  EBDA_CONSENT_MAX_AGE_DAYS,
} from '../../packages/shared/src/tracking/consent';
import {
  EBDA_ATTRIBUTION_COOKIE,
  EBDA_ATTRIBUTION_MAX_AGE_DAYS,
} from '../../packages/shared/src/tracking/attribution';

afterEach(() => {
  cleanup();
  ctx.language = 'en';
});

describe('marketing /cookies (ebda.app)', () => {
  it('is a legal page in the sitemap, ar + en', () => {
    expect(LEGAL_EXTRA_SLUGS).toContain('cookies');
    const urls = sitemapMarketing().map(e => e.url);
    expect(urls).toContain('https://ebda.app/cookies/');
    expect(urls).toContain('https://ebda.app/en/cookies/');
  });

  for (const l of ['ar', 'en'] as const) {
    it(`${l}: renders and states the cookie names and lifetimes the code sets`, () => {
      const html = renderToStaticMarkup(<LegalPage locale={l} page="cookies" />);
      const text = COPY[l].legalPages.cookies.sections.flatMap(s => s.p).join('\n');
      expect(html).toContain(COPY[l].legalPages.cookies.title);
      expect(text).toContain(EBDA_CONSENT_COOKIE);
      expect(text).toContain(String(EBDA_CONSENT_MAX_AGE_DAYS));
      expect(text).toContain(EBDA_ATTRIBUTION_COOKIE);
      expect(text).toContain(String(EBDA_ATTRIBUTION_MAX_AGE_DAYS));
      // it makes no promise beyond the privacy policy: it defers to it
      expect(COPY[l].legalPages.cookies.note).toBeTruthy();
    });
    it(`${l}: is in the "more legal documents" list`, () => {
      expect(COPY[l].legalPages.more.links.map(x => x.slug)).toContain('cookies');
      expect(pagePath(l, 'cookies')).toMatch(/cookies$/);
    });
  }

  it('the shared footer (marketing, help, docs, status) links the notice in both languages', () => {
    for (const l of ['ar', 'en'] as const) {
      const legal = siteFooter(l).columns.find(c => c.id === 'legal')!;
      const hrefs = legal.links.map(x => x.href);
      expect(hrefs.some(h => h.endsWith('/cookies/'))).toBe(true);
    }
  });

  it('both cookie bars link the notice, not the privacy page', () => {
    expect(readFileSync('apps/marketing/src/lib/tracker.ts', 'utf8')).toContain("'cookies'");
    expect(readFileSync('apps/admin/src/lib/ebda-tracker.ts', 'utf8')).toContain('/cookies/');
    expect(readFileSync('apps/web/src/components/CookieConsentBanner.tsx', 'utf8')).toContain(
      "storeUrl('/cookies')"
    );
  });
});

describe('storefront /cookies', () => {
  for (const l of ['en', 'ar'] as const) {
    it(`${l}: lists the cookies the storefront code sets and keeps tap targets >= 44px`, () => {
      ctx.language = l;
      const { container } = render(<CookiesClient />);
      const text = container.textContent ?? '';
      for (const name of [
        'force-cookie-consent',
        'force-language',
        'refresh_token',
        'affiliate_ref',
      ])
        expect(text).toContain(name);
      // every link / button the page draws is at least 44px tall
      const controls = [...container.querySelectorAll('a, button')];
      expect(controls.length).toBeGreaterThanOrEqual(2);
      for (const c of controls) expect(c.className).toMatch(/min-h-11/);
      expect(container.querySelector('a[href="/privacy"]')).toBeTruthy();
    });
  }

  it('the lifetimes in the copy match the code', () => {
    const consent = readFileSync('apps/web/src/contexts/ConsentContext.tsx', 'utf8');
    const lang = readFileSync('apps/web/src/contexts/LanguageContext.tsx', 'utf8');
    const aff = readFileSync('apps/web/src/components/AffiliateTracker.tsx', 'utf8');
    expect(consent).toContain("COOKIE_NAME = 'force-cookie-consent'");
    expect(consent).toContain('max-age=31536000'); // 1 year
    expect(lang).toContain("writeCookie('force-language'");
    expect(aff).toContain("cookieName = 'affiliate_ref'");
    expect(aff).toContain('setDate(expires.getDate() + 30)'); // 30 days
  });
});

describe('storefront sitemap', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  function world(disabledCmsSlugs: string[]) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
        if (url.pathname.endsWith('/public/store/resolve'))
          return json({
            success: true,
            data: { store: { id: 's1', slug: 'shop' }, disabledCmsSlugs },
          });
        if (url.pathname.endsWith('/public/products'))
          return json({ data: { products: [], meta: { totalPages: 1 } } });
        return { ok: false, status: 404, json: async () => ({}) };
      })
    );
  }
  const paths = async () => (await sitemapWeb()).map(e => new URL(e.url).pathname);

  it('lists /cookies and /about by default', async () => {
    ctx.host = 'cookies-a.example';
    world([]);
    const p = await paths();
    expect(p).toContain('/cookies');
    expect(p).toContain('/about');
  });

  it('a merchant-disabled About page (410) is left out; /cookies stays, even with every policy off', async () => {
    ctx.host = 'cookies-b.example';
    world(['about', 'privacy', 'terms', 'shipping', 'returns']);
    const p = await paths();
    expect(p).not.toContain('/about');
    expect(p).toContain('/cookies');
  });
});

describe('docs/privacy/data-map.md', () => {
  const md = readFileSync('docs/privacy/data-map.md', 'utf8');
  it('names no Neon store for live data', () => {
    expect(md).not.toMatch(/Neon only/);
    expect(md).not.toMatch(/\(Neon;/);
    expect(md).not.toMatch(/Neon PITR/);
    // every remaining Neon mention says it is retired
    for (const line of md.split('\n').filter(l => /Neon/.test(l)))
      expect(line, line.slice(0, 80)).toMatch(/retired|no longer exist/);
  });
  it('places the per-store tables on the StoreDO and the platform one on D1', () => {
    for (const t of ['search_query_daily', 'qr_scan_daily', 'webhook_deliveries']) {
      const row = md.split('\n').find(l => l.includes('`' + t + '`'))!;
      expect(row, t).toContain('Durable Object (StoreDO)');
    }
    expect(md).toMatch(/`ci_insights` \(D1 `ebda-platform`/);
    expect(md).toMatch(/`ci_hint_logs` \(StoreDO/);
  });
});
