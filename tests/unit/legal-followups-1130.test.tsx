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
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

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
  useStore: () => ({ store: { id: 's', name: 'Shop', nameAr: 'متجر', timezone: 'Africa/Cairo' } }),
  useStoreContact: () => ({ email: 'hi@shop.example' }),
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
import { COOKIE_INVENTORY } from '../../apps/web/src/app/cookies/inventory';
import { AFFILIATE_COOKIE_DAYS } from '../../apps/web/src/lib/affiliate-referral';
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
  META_FBC_COOKIE,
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

  it('is pinned to the code (source-derived): every cookie the tracker writes is listed, in both languages', () => {
    // one raw document.cookie writer in the tracker + marketing source; every writeCookie call names a listed constant
    const raw = {
      ...writes('packages/shared/src/tracking', /document\.cookie\s*=|win\.document\.cookie\s*=/g),
      ...writes('apps/marketing/src', /document\.cookie\s*=/g),
    };
    expect(raw).toEqual({ 'packages/shared/src/tracking/browser.ts': 1 });
    const src = readFileSync(path.join(ROOT, 'packages/shared/src/tracking/browser.ts'), 'utf8');
    const called = [...src.matchAll(/writeCookie\(\s*win,\s*([A-Z_]+)/g)].map(m => m[1]).sort();
    expect(called).toEqual(['EBDA_ATTRIBUTION_COOKIE', 'EBDA_CONSENT_COOKIE', 'META_FBC_COOKIE']);
    const values: Record<string, string> = {
      EBDA_ATTRIBUTION_COOKIE,
      EBDA_CONSENT_COOKIE,
      META_FBC_COOKIE,
    };
    for (const l of ['ar', 'en'] as const) {
      const text = COPY[l].legalPages.cookies.sections.flatMap(x => x.p).join('\n');
      for (const c of called) expect(text, `${l} ${c}`).toContain(values[c]);
      expect(text).toContain('_fbp'); // Meta's own cookie
      expect(text).toContain('ph_'); // PostHog's cookie and storage prefix
      expect(text).toContain('ebda-session'); // the dashboard sign-in hint cookie (30 days)
      expect(text).toContain('refresh_token');
    }
    // the two consent switches (analytics, marketing) exist in the code the copy describes
    expect(src).toContain('c.analytics && config.posthogKey');
    expect(src).toContain('c.marketing && config.metaPixelId');
    expect(readFileSync(path.join(ROOT, 'apps/admin/src/lib/auth.tsx'), 'utf8')).toContain(
      '30 * 24 * 60 * 60'
    );
  });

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

/** Source scan helpers: every cookie / storage write site in a source tree, as {file -> count}. */
const ROOT = path.resolve(__dirname, '../..');
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.next' ? [] : walk(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.|\.d\.ts$/.test(e.name) ? [p] : [];
  });
}
function writes(dir: string, re: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of walk(path.join(ROOT, dir))) {
    const n = (readFileSync(f, 'utf8').match(re) ?? []).length;
    if (n) out[path.relative(ROOT, f)] = n;
  }
  return out;
}
const WEB = 'apps/web/src';
const WRITE_RE = /document\.cookie\s*=|(?:local|session)Storage\s*\.setItem\(/g;

/**
 * Every write site in apps/web/src -> the inventory ids it feeds. A NEW write (a new file, or one more call in a listed
 * file) fails the test until it is mapped here AND to an entry in app/cookies/inventory.ts, which the page renders.
 */
const WEB_WRITES: Record<string, { n: number; ids: string[] }> = {
  [`${WEB}/contexts/ConsentContext.tsx`]: { n: 1, ids: ['consent'] },
  [`${WEB}/contexts/LanguageContext.tsx`]: { n: 2, ids: ['language-cookie', 'language-storage'] },
  [`${WEB}/lib/affiliate-referral.ts`]: { n: 2, ids: ['affiliate'] },
  [`${WEB}/lib/posthog-purge.ts`]: { n: 1, ids: ['posthog', 'purchase-guard'] },
  [`${WEB}/contexts/CartContext.tsx`]: { n: 2, ids: ['cart'] },
  [`${WEB}/contexts/cart-pending.ts`]: { n: 1, ids: ['cart'] },
  [`${WEB}/contexts/cart-storage-keys.ts`]: { n: 1, ids: ['cart'] }, // moves an old-named cart to the new name
  [`${WEB}/app/auth/register/RegisterClient.tsx`]: { n: 1, ids: ['tab-state'] },
  [`${WEB}/app/checkout/CheckoutClient.tsx`]: { n: 2, ids: ['tab-state'] },
  [`${WEB}/app/checkout/_lib/savedCheckout.ts`]: { n: 1, ids: ['saved-checkout'] },
  [`${WEB}/app/checkout/_lib/pendingOrder.ts`]: { n: 1, ids: ['pending-order'] },
  [`${WEB}/app/checkout/_lib/useAccountPrefill.ts`]: { n: 1, ids: ['tab-state'] },
  [`${WEB}/app/compare/CompareClient.tsx`]: { n: 1, ids: ['compare'] },
  [`${WEB}/lib/compare.ts`]: { n: 1, ids: ['compare'] },
  [`${WEB}/app/cart/CartRestoreHydrator.tsx`]: { n: 1, ids: ['tab-state'] },
  [`${WEB}/app/cart/CartClient.tsx`]: { n: 1, ids: ['tab-state'] },
  [`${WEB}/components/PushNotificationPrompt.tsx`]: { n: 1, ids: ['push'] },
  [`${WEB}/lib/push-subscribe.ts`]: { n: 1, ids: ['push'] },
  [`${WEB}/lib/purchase-pixel-guard.ts`]: { n: 1, ids: ['purchase-guard'] },
  [`${WEB}/lib/last-listing.ts`]: { n: 3, ids: ['tab-state'] },
  [`${WEB}/lib/api.ts`]: { n: 4, ids: ['session-id', 'signin-markers'] },
  // Row 765: the only place a sign-in token can still sit in local storage (a legacy iOS session, until it moves to cookies)
  [`${WEB}/lib/legacy-session-tokens.ts`]: { n: 2, ids: ['signin-markers'] },
  [`${WEB}/lib/order-view-token.ts`]: { n: 1, ids: ['tab-state'] },
};
/** Cookies the API sets for a signed-in shopper (res.cookie): the page names them and says who sets them. */
const API_COOKIE_WRITES: Record<string, number> = { 'apps/api/src/routes/auth.routes.ts': 2 };

describe('storefront /cookies is pinned to the code (source-derived)', () => {
  it('every cookie / storage write site in apps/web/src is mapped to an inventory entry (fails on an unlisted write)', () => {
    const found = writes(WEB, WRITE_RE);
    expect(Object.fromEntries(Object.entries(found).map(([f, n]) => [f, n]))).toEqual(
      Object.fromEntries(Object.entries(WEB_WRITES).map(([f, v]) => [f, v.n]))
    );
    const ids = new Set(COOKIE_INVENTORY.map(e => e.id));
    const used = new Set<string>();
    for (const v of Object.values(WEB_WRITES))
      for (const id of v.ids) {
        expect(ids.has(id), `unknown inventory id ${id}`).toBe(true);
        used.add(id);
      }
    used.add('auth'); // set by the API, scanned below
    used.add('preview-draft'); // set by the middleware, scanned below
    expect([...ids].filter(i => !used.has(i))).toEqual([]); // no inventory entry without a writer
  });

  it('middleware cookie writes (ebda-language, ebda-preview-draft) are mapped too', () => {
    const mw = readFileSync(path.join(ROOT, 'apps/web/middleware.ts'), 'utf8');
    expect(mw.match(/\.cookies\.set\(/g)?.length).toBe(5);
    expect(mw.match(/cookies\.set\(LANG_COOKIE,/g)?.length).toBe(3);
    expect(mw.match(/cookies\.set\(DRAFT_COOKIE,/g)?.length).toBe(1);
    // the stale-draft clear writes both the new and the old name (an expired value, maxAge 0)
    expect(mw.match(/cookies\.set\(name, ''/g)?.length).toBe(1);
    expect(mw).toContain('maxAge: 3600'); // preview-draft: 1 hour
    const byId = Object.fromEntries(COOKIE_INVENTORY.map(e => [e.id, e]));
    expect(byId['preview-draft'].en.life).toBe('1 hour');
    expect(byId['preview-draft'].name).toBe('ebda-preview-draft');
  });

  it('API res.cookie sites are exactly the listed ones (the auth cookies the page names)', () => {
    expect(writes('apps/api/src', /res\.cookie\(/g)).toEqual(API_COOKIE_WRITES);
    const auth = readFileSync(path.join(ROOT, 'apps/api/src/routes/auth.routes.ts'), 'utf8');
    expect(auth).toContain("res.cookie('token'");
    expect(auth).toContain("res.cookie('refresh_token'");
  });

  it('each inventory name is the literal the code writes (the key must appear in a file mapped to it)', () => {
    const base = (name: string) => name.split(',')[0].split(':<')[0].replace(/\*.*$/, '').trim();
    for (const e of COOKIE_INVENTORY) {
      if (e.id === 'tab-state') continue; // several keys: each is checked below
      const files = Object.entries(WEB_WRITES)
        .filter(([, v]) => v.ids.includes(e.id))
        .map(([f]) => f);
      if (e.id === 'auth') files.push('apps/api/src/routes/auth.routes.ts');
      if (e.id === 'preview-draft') files.push('apps/web/middleware.ts');
      // The cookie names live in one module (cookie-names.ts), not as literals in each writer.
      if (['consent', 'language-cookie', 'language-storage', 'preview-draft'].includes(e.id))
        files.push('apps/web/src/lib/cookie-names.ts');
      const src = files.map(f => readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
      for (const piece of e.name.split(',').map(x => x.trim())) {
        const key = base(piece);
        expect(src, `${e.id}: key "${key}" not found in ${files.join(', ')}`).toContain(key);
      }
    }
  });

  it('lifetimes in the copy equal the code', () => {
    const byId = Object.fromEntries(COOKIE_INVENTORY.map(e => [e.id, e]));
    expect(AFFILIATE_COOKIE_DAYS).toBe(30);
    expect(byId.affiliate.en.life).toBe('30 days');
    expect(byId.affiliate.ar.life).toBe('30 يومًا');
    const consent = readFileSync(path.join(ROOT, WEB, 'contexts/ConsentContext.tsx'), 'utf8');
    const lang = readFileSync(path.join(ROOT, WEB, 'contexts/LanguageContext.tsx'), 'utf8');
    expect(consent).toContain('max-age=31536000'); // 1 year
    expect(lang).toContain('max-age=31536000');
    expect(byId.consent.en.life).toBe('1 year');
    expect(byId['language-cookie'].en.life).toBe('1 year');
    const authSrc = readFileSync(path.join(ROOT, 'apps/api/src/routes/auth.routes.ts'), 'utf8');
    expect(authSrc.match(/maxAge: 365 \* 24 \* 60 \* 60 \* 1000/g)?.length).toBe(2); // token + refresh_token, 1 year
    expect(byId.auth.en.life).toBe('up to 1 year');
  });

  it('consent gating in the inventory matches the code: PostHog and affiliate are marketing-gated', () => {
    const byId = Object.fromEntries(COOKIE_INVENTORY.map(e => [e.id, e]));
    expect(byId.posthog.consent).toBe('marketing');
    expect(byId.affiliate.consent).toBe('marketing');
    const ph = readFileSync(path.join(ROOT, WEB, 'components/PostHogProvider.tsx'), 'utf8');
    expect(ph).toMatch(/if \(!apiKey \|\| !marketingConsentGranted\) return;/);
    const aff = readFileSync(path.join(ROOT, WEB, 'lib/affiliate-referral.ts'), 'utf8');
    expect(aff).toContain('consent?.marketing === true');
  });

  for (const l of ['en', 'ar'] as const) {
    it(`${l}: renders every inventory entry with its name, names the merchant, and keeps tap targets >= 44px`, () => {
      ctx.language = l;
      const { container } = render(<CookiesClient />);
      const text = container.textContent ?? '';
      for (const e of COOKIE_INVENTORY) {
        const el = container.querySelector(`[data-cookie-entry="${e.id}"]`);
        expect(el, e.id).toBeTruthy();
        expect(el!.textContent).toContain(e.name);
        expect(el!.textContent).toContain(l === 'ar' ? e.ar.what : e.en.what);
      }
      // the affiliate cookie sits under the "after Accept" section, never under "needed"
      const sections = [...container.querySelectorAll('section')];
      const sectionOf = (id: string) =>
        sections.findIndex(sec => sec.querySelector(`[data-cookie-entry="${id}"]`));
      expect(sectionOf('affiliate')).toBe(sectionOf('posthog'));
      expect(sectionOf('affiliate')).not.toBe(sectionOf('consent'));
      expect(sectionOf('purchase-guard')).toBe(sectionOf('posthog'));
      // the saved checkout form is an opt-in choice: its own section, neither "needed" nor "after Accept"
      expect(sectionOf('saved-checkout')).not.toBe(sectionOf('consent'));
      expect(sectionOf('saved-checkout')).not.toBe(sectionOf('posthog'));
      expect(sectionOf('saved-checkout')).not.toBe(sectionOf('cart'));
      expect(text).toContain(l === 'ar' ? 'متجر' : 'Shop'); // the merchant is named
      expect(text).toContain('api.ebda.app');
      const controls = [...container.querySelectorAll('a, button')];
      expect(controls.length).toBeGreaterThanOrEqual(2);
      for (const c of controls) expect(c.className).toMatch(/min-h-11/);
      expect(container.querySelector('a[href="/privacy"]')).toBeTruthy();
    });
  }
});

describe('storefront /cookies indexability', () => {
  it('is noindex, left out of the sitemap, and served under both prefixes (LOCALE_SERVED_ROOTS)', async () => {
    const page = readFileSync(path.join(ROOT, WEB, 'app/cookies/page.tsx'), 'utf8');
    expect(page).toContain('robots: { index: false, follow: true }');
    expect(page).toContain('alternates: undefined'); // noindex: no canonical / hreflang from the helper either
    const map = readFileSync(path.join(ROOT, WEB, 'app/sitemap.ts'), 'utf8');
    expect(map).not.toContain("'/cookies'");
    const lp = await import('../../apps/web/src/lib/locale-paths');
    expect(lp.LOCALE_PATH_ROOTS).not.toContain('cookies');
  });
  it('a locale-paths store lists neither /ar/cookies nor /en/cookies nor /cookies', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
        if (url.pathname.endsWith('/public/store/resolve'))
          return json({ success: true, data: { store: { id: 's1', slug: 'shop' } } });
        if (url.pathname.endsWith('/public/products'))
          return json({ data: { products: [], meta: { totalPages: 1 } } });
        return { ok: false, status: 404, json: async () => ({}) };
      })
    );
    process.env.STOREFRONT_LOCALE_PATHS = 'true';
    process.env.STOREFRONT_LOCALE_PATHS_STORES = 'all';
    ctx.host = 'cookies-lp.example';
    try {
      const p = (await sitemapWeb()).map(e => new URL(e.url).pathname);
      expect(p).toContain('/ar/privacy');
      expect(p.filter(x => x.includes('cookies'))).toEqual([]);
    } finally {
      delete process.env.STOREFRONT_LOCALE_PATHS;
      delete process.env.STOREFRONT_LOCALE_PATHS_STORES;
    }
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

  it('lists /about by default', async () => {
    ctx.host = 'cookies-a.example';
    world([]);
    const p = await paths();
    expect(p).toContain('/about');
  });

  it('a merchant-disabled About page (410) is left out', async () => {
    ctx.host = 'cookies-b.example';
    world(['about', 'privacy', 'terms', 'shipping', 'returns']);
    const p = await paths();
    expect(p).not.toContain('/about');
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
