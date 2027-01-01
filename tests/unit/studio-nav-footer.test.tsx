/**
 * The ONE studio navigation and footer (public sites audit 2026-11-03, section 4; rulings NAV-PRODUCT-OF-PAGE-1,
 * NAV-CTA-1, NAV-CHAT-SLUG-1, AR-STUDIO-NAME-1). The brand module is the single data source; this file proves the
 * marketing React `Header`/`Footer` and the string renderers used by help, docs and status draw the same links, in the
 * same groups and order, in ar and en, and that the page-kind and redirect rules hold.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { acquireSiteBuildLock } from '../helpers/site-build-lock';
import {
  BRAND,
  SITE_FOOTER_CSS,
  officeInfo,
  serviceInfo,
  siteFooter,
  siteFooterHtml,
  siteNavBar,
  siteNavCta,
  siteNavLogin,
  siteNavProducts,
  siteNavResources,
  siteNavStudio,
  studioHomeLink,
  productBar,
  type NavLang,
} from '../../packages/shared/src/brand';
import { renderStatusPage } from '../../apps/status/src/render';
import { Header } from '../../apps/marketing/src/components/Header';
import { Footer } from '../../apps/marketing/src/components/Footer';
import { footerExploreColumns } from '../../apps/marketing/src/lib/footer-explore';
import { ContactPage } from '../../apps/marketing/src/components/ContactPage';
import { LegalPage } from '../../apps/marketing/src/components/LegalPage';
import {
  jsonLd,
  pageMetadata,
  studioJsonLd,
  whatsappJsonLd,
} from '../../apps/marketing/src/lib/seo';
import { Home } from '../../apps/marketing/src/components/Home';
import { FOR_SLUGS, productOfPage, SITE_PAGES } from '../../apps/marketing/src/lib/site';
import type { Snapshot } from '../../apps/status/src/types';
import { COPYRIGHT_YEAR } from '../../apps/marketing/src/lib/copyright-year';

const ROOT = path.resolve(__dirname, '../..');
const read = (...p: string[]) => readFileSync(path.join(ROOT, ...p), 'utf8');
const ORIGIN = 'https://ebda.app';
/** Competitor names (COMPARE-OFF-MAIN-1); Arabic cart (سلة) is a common word, so only the platform phrasing is matched. */
const COMPETITOR_NAMES =
  /shopify|salla|zid\b|wuilt|youcan|easyorders|expandcart|woocommerce|شوبيفاي|ويلت|يوكان|إيزي أوردرز|إكسباند كارت|(?<![ء-ي])زد(?![ء-ي])/i;
const snap = {
  overall: 'operational',
  components: [],
  active: [],
  recent: [],
  generatedAt: Date.now(),
} as unknown as Snapshot;

/** `<a ...href="x"...>label</a>` pairs of an HTML fragment, hrefs made absolute and trailing-slash-insensitive (next/link drops the slash outside a Next build). */
const anchors = (html: string) =>
  [...html.matchAll(/<a\b[^>]*?\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(m => {
    const href = m[1].startsWith('/') ? ORIGIN + m[1] : m[1];
    return {
      href: href.replace(/\/(#|$)/, '$1'),
      label: m[2]
        .replace(/<span class="sr-only">[^<]*<\/span>/g, '') // SiteLink's hidden new-tab note
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    };
  });
const norm = (links: { href: string; label: string }[]) =>
  links.map(l => `${l.label} -> ${l.href.replace(/\/(#|$)/, '$1')}`);
const model = (links: { href: string; label: string }[]) => norm(links);

const groupsOfMenu = (menuHtml: string) =>
  [
    ...menuHtml.matchAll(/<li class="menu-group[^"]*"><p>([^<]+)<\/p><ul>([\s\S]*?)<\/ul><\/li>/g),
  ].map(m => ({ title: m[1], links: model(anchors(m[2])) }));
const navOf = (html: string) => /<nav class="top-nav"[\s\S]*?<\/nav>/.exec(html)![0];
const menuOf = (html: string) => html.slice(html.indexOf('<details class="nav-menu">'));
const colsOf = (html: string) =>
  [
    ...html.matchAll(
      /<nav class="sf-col[^"]*"[^>]*><h2[^>]*>([^<]+)<\/h2><ul>([\s\S]*?)<\/ul><\/nav>/g
    ),
  ].map(m => ({ title: m[1], links: model(anchors(m[2])) }));

describe('brand module nav data', () => {
  for (const lang of ['ar', 'en'] as NavLang[]) {
    it(`${lang}: every link is absolute https, the wordmark is the studio home, Chat stays at /whatsapp/`, () => {
      const all = [
        studioHomeLink(lang),
        ...siteNavProducts(lang),
        ...siteNavResources(lang),
        ...siteNavStudio(lang),
        ...siteNavLogin(lang).items,
        siteNavCta(lang),
        ...siteFooter(lang).columns.flatMap(c => c.links),
      ];
      for (const l of all) expect(l.href, l.id).toMatch(/^https:\/\//);
      expect(studioHomeLink(lang).href).toBe(lang === 'ar' ? `${ORIGIN}/` : `${ORIGIN}/en/`);
      expect(siteNavProducts(lang)[1].href).toBe(
        lang === 'ar' ? `${ORIGIN}/whatsapp/` : `${ORIGIN}/en/whatsapp/`
      );
      // MKT-1130-NAV-1: the ONE studio CTA is "Open your store", straight to the Store sign-up
      expect(siteNavCta(lang).href).toBe('https://store.ebda.app/signup');
      expect(siteNavCta(lang).label).toBe(lang === 'ar' ? 'افتح متجرك' : 'Open your store');
      expect(all.map(l => l.label).join(' ')).not.toMatch(/WhatsApp (?:Chat|Store)|Ebda WhatsApp/);
    });
    it(`${lang}: the product bar anchors carry the trailing slash (one hop) and the CTA is the product's own`, () => {
      for (const kind of ['store', 'chat'] as const) {
        const b = productBar(kind, lang);
        for (const l of b.links) expect(l.path, l.id).toMatch(/\/(#[a-z]+)?$/);
        // Ebda Chat is not open to merchants yet (CHAT_SELF_START): the button asks to be told when it opens
        expect(b.cta.href).toBe(
          kind === 'store'
            ? 'https://store.ebda.app/signup'
            : `https://ebda.app${lang === 'en' ? '/en' : ''}/contact/?topic=want-chat`
        );
      }
    });
    it(`${lang}: the shared footer is brand + four columns (Products first, Resources, Studio, Legal), no competitor links, no legal entity name`, () => {
      const f = siteFooter(lang);
      expect(f.columns.map(c => c.id)).toEqual(['products', 'resources', 'studio', 'legal']);
      const flat = f.columns.flatMap(c => c.links);
      const col = (id: string) => f.columns.find(c => c.id === id)!.links.map(l => l.href);
      expect(flat.some(l => /\/compare\//.test(l.href))).toBe(false);
      // a phone gets one «all legal pages» link in place of the long list (the desktop-only links keep the Chat documents reachable)
      expect(f.columns.find(c => c.id === 'legal')!.links.filter(l => l.phoneOnly)).toHaveLength(1);
      // the company site is one footer link (Ruling DOMAINS-1130)
      expect(col('studio')).toContain(
        `https://${BRAND.hosts.company}${lang === 'en' ? '/en/' : ''}`
      );
      // security.txt is for security researchers, not a footer link; the file and the security address stay
      expect(flat.map(l => l.id)).not.toContain('security-txt');
      // the Chat documents are reachable from the footer (audit P1-4)
      for (const d of ['whatsapp-terms', 'whatsapp-privacy', 'whatsapp-dpa'])
        expect(
          flat.some(l => l.href.includes(`/legal/${d}/`)),
          d
        ).toBe(true);
      for (const r of ['help', 'docs', 'status'])
        expect(
          flat.some(l => l.href.includes(`${r}.ebda.app`)),
          r
        ).toBe(true);
      expect(JSON.stringify(f)).not.toMatch(/تكنولوجيا المعلومات|legal entity/);
      expect(JSON.stringify(f)).not.toContain(BRAND.company.legalNameEn);
    });
  }
});

describe('studio-level links never carry a bare product-specific label (Ahmad, footer ruling 2026-11-03)', () => {
  // Store-only documents that productOfPage() cannot tell from studio pages by slug
  const STORE_DOCS = ['merchant-agreement', 'refund'];
  const slugOf = (href: string) =>
    href
      .replace(/^https:\/\/ebda\.app/, '')
      .replace(/^\/en(?=\/|$)/, '')
      .replace(/[#?].*$/, '')
      .replace(/^\/|\/$/g, '');
  for (const lang of ['ar', 'en'] as NavLang[]) {
    it(`${lang}: a footer or nav link to a Store-only or Chat-only page names its product in the label`, () => {
      const names = {
        store: lang === 'ar' ? 'ابدأ ستور' : 'Ebda Store',
        chat: lang === 'ar' ? 'ابدأ شات' : 'Ebda Chat',
      };
      const links = [
        ...siteFooter(lang).columns.flatMap(c => c.links),
        ...siteNavProducts(lang),
        ...siteNavResources(lang),
        ...siteNavStudio(lang),
        siteNavCta(lang),
      ];
      let checked = 0;
      for (const l of links) {
        if (!l.href.startsWith('https://ebda.app')) continue;
        const slug = slugOf(l.href);
        const kind = STORE_DOCS.includes(slug) ? 'store' : productOfPage(slug);
        if (kind === 'studio') continue;
        // the Compare and A-store-for columns name the competitor / the vertical; their column heading carries the context (MKT-1130-NAV-1)
        if (/^(compare|for)\//.test(slug)) continue;
        checked++;
        expect(l.label, `${l.href} is ${kind}-only`).toContain(names[kind]);
      }
      expect(checked).toBeGreaterThan(8);
      // generic "Features" is Store's, never studio-level (the label says Store, or it is not there)
      for (const l of links)
        if (/^(المميزات|Features)$/.test(l.label)) throw new Error(`bare ${l.label}`);
      // the full company name is the company link's own label and no other link's (NAME-AR-FINAL-1223)
      const company = links.filter(l => /ابدأ ستوديو|للذكاء الاصطناعي/.test(l.label));
      expect(company.length > 0).toBe(lang === 'ar');
      for (const l of company)
        expect([l.label, l.href]).toEqual([BRAND.nameAr, `https://${BRAND.hosts.company}`]);
    });
  }
});

describe('marketing React header and footer equal the brand data and the support-site renderers', () => {
  for (const lang of ['ar', 'en'] as NavLang[]) {
    const page = renderToStaticMarkup(<Header locale={lang} page="about" />);
    it(`${lang}: studio bar, groups and order`, () => {
      const prods = siteNavProducts(lang);
      const res = siteNavResources(lang);
      const studio = siteNavStudio(lang);
      const login = siteNavLogin(lang);
      const desktop = anchors(
        page.slice(
          page.indexOf('<ul class="nav-links">'),
          page.indexOf('<details class="nav-menu">')
        )
      );
      // the bar is the flat row of siteNavBar (Ruling MKT-1130-NAV-2); Log in and the CTA sit in the actions block
      expect(norm(desktop)).toEqual(model(siteNavBar(lang)));
      const groups = groupsOfMenu(menuOf(page));
      expect(groups.map(g => g.links)).toEqual([
        model(prods),
        model(res),
        model(studio),
        model(login.items),
      ]);
      // the same groups the support sites' mobile menu renders
      const html = siteNavHtmlFor(lang);
      expect(groupsOfMenu(menuOf(html)).map(g => g.links)).toEqual(groups.map(g => g.links));
      // the Log in menu and the studio CTA
      expect(norm(anchors(page.slice(page.indexOf('class="header-actions"'))))).toEqual(
        // LOOK-SIGNUP-LANG-1222: the English pages carry the language to the sign-up page
        expect.arrayContaining(
          model([
            ...login.items,
            {
              ...siteNavCta(lang),
              href: `${siteNavCta(lang).href}${lang === 'en' ? '?lang=en' : ''}`,
            },
          ])
        )
      );
    });
    it(`${lang}: the footer columns equal the support-site footer`, () => {
      const react = renderToStaticMarkup(<Footer locale={lang} />);
      const strings = siteFooterHtml(lang, '<img>', COPYRIGHT_YEAR);
      const noCookie = (cols: ReturnType<typeof colsOf>) =>
        cols.map(c => ({
          ...c,
          links: c.links.filter(l => !l.startsWith(lang === 'ar' ? 'إعدادات' : 'Cookie')),
        }));
      // the marketing footer adds one column (A store for: Ruling DESIGN-LEAD-2, scoped to this site; no Compare column, COMPARE-OFF-MAIN-1); every other column is the shared one
      const own = (cols: ReturnType<typeof colsOf>) =>
        cols.filter(c => !footerExploreColumns(lang).some(x => x.title === c.title));
      expect(noCookie(own(colsOf(react)))).toEqual(noCookie(colsOf(strings)));
      const extra = colsOf(react).filter(c =>
        footerExploreColumns(lang).some(x => x.title === c.title)
      );
      expect(extra).toHaveLength(1);
      expect(extra[0]!.links).toHaveLength(FOR_SLUGS.length);
      // COMPARE-OFF-MAIN-1: the footer names no competitor and links no comparison page
      expect(react).not.toMatch(/\/compare/);
      expect(react).not.toMatch(COMPETITOR_NAMES);
      expect(own(colsOf(react)).map(c => c.title)).toEqual(
        siteFooter(lang).columns.map(c => c.title)
      );
      expect(anchors(react.match(/<div class="sf-brand">[\s\S]*?<\/dl>/)![0])).toEqual(
        anchors(strings.match(/<div class="sf-brand">[\s\S]*?<\/dl>/)![0])
      );
      expect(react).toContain(siteFooter(lang).copyright(COPYRIGHT_YEAR));
      expect(strings).toContain(siteFooter(lang).copyright(COPYRIGHT_YEAR));
    });
  }
  it('chrome.css carries the shared footer CSS verbatim (one design, two stylesheets)', () => {
    const css = read('apps/marketing/src/app/chrome.css');
    const m = /site-footer:start[^*]*\*\/([\s\S]*?)\/\* site-footer:end/.exec(css);
    expect(m, 'the site-footer block markers').not.toBeNull();
    const n = (x: string) =>
      x
        .toLowerCase()
        .replace(/(?<!\d)\.(\d)/g, '0.$1')
        .replace(/\s+/g, '')
        .replace(/;}/g, '}')
        .replace(/'/g, '');
    expect(n(m![1])).toBe(n(SITE_FOOTER_CSS));
  });
});

// the nav the three support renderers share, as the status Worker draws it
import { siteNavHtml } from '../../packages/shared/src/brand';
const siteNavHtmlFor = (lang: NavLang) => siteNavHtml(lang, 'status');

describe('support sites: identical footer, language-correct links, no dead internal links', () => {
  let release: () => void = () => {};
  beforeAll(async () => {
    release = await acquireSiteBuildLock();
    for (const app of ['docs', 'help'])
      execFileSync('npm', ['run', 'build', '-w', `apps/${app}`], { cwd: ROOT, stdio: 'pipe' });
  }, 840_000);
  afterAll(() => release());
  const footerOf = (html: string) =>
    /<footer class="site-footer band-dark sf">[\s\S]*?<\/footer>/
      .exec(html)![0]
      .replace(/(<p class="sf-name">)(?:<img[^>]*>|<svg[\s\S]*?<\/svg>)/, '$1<mark/>');
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: help, docs and status render the identical footer`, () => {
      const docs = read('apps/docs/out', lang === 'ar' ? 'ar/index.html' : 'index.html');
      const help = read('apps/help/out', lang === 'ar' ? 'index.html' : 'en/index.html');
      const status = renderStatusPage(snap, lang, 'https://status.ebda.app');
      // identical except the ready WhatsApp message, which names each site (whatsapp-links-carry-a-message.test.tsx)
      const same = (html: string) =>
        footerOf(html).replace(/(https:\/\/wa\.me\/\d+)\?text=[^"]+/, '$1');
      const f = same(help);
      expect(same(docs)).toBe(f);
      expect(same(status)).toBe(f);
      // an English page never links an Arabic root, nor the other way round (audit P1-8)
      const hrefs = anchors(f).map(a => a.href);
      const want = siteNavResources(lang).map(r => r.href);
      for (const h of want) expect(hrefs, h).toContain(h.replace(/\/$/, ''));
    });
  }
  it('no dead /ar/ help links and the account-security app path resolves to a real page', () => {
    for (const f of readdirSync(path.join(ROOT, 'apps/help/content/ar'))) {
      if (!f.endsWith('.mdx')) continue;
      expect(read('apps/help/content/ar', f), f).not.toMatch(/\]\(\/ar\//);
    }
    for (const l of ['ar', 'en'])
      expect(read(`apps/help/content/${l}/account-security.mdx`)).toContain(
        'appPath: /account/security'
      );
    expect(statSync(path.join(ROOT, 'apps/admin/src/app/account/security/page.tsx')).isFile()).toBe(
      true
    );
  });
});

describe('Log in is product-specific on a product page (MKT-WA-CHROME-1)', () => {
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: a Chat page never links the Store app, a Store page never links the Chat app, the studio lists both`, () => {
      const chat = renderToStaticMarkup(<Header locale={lang} page="legal/whatsapp-terms" />);
      const store = renderToStaticMarkup(<Header locale={lang} page="features" />);
      const studio = renderToStaticMarkup(<Header locale={lang} page="about" />);
      expect(chat).not.toContain('store.ebda.app');
      expect(chat).toContain('href="https://chat.ebda.app"');
      expect(store).not.toContain('chat.ebda.app');
      expect(store).toContain('https://store.ebda.app/login');
      expect(studio).toContain('https://store.ebda.app/login');
      expect(studio).toContain('chat.ebda.app');
    });
  }
});

describe('page kinds (NAV-PRODUCT-OF-PAGE-1)', () => {
  it('studio | store | chat, the Store family is an explicit list and the default is studio', () => {
    for (const p of [
      'contact',
      'credits',
      'support',
      'legal',
      'privacy',
      'terms',
      'merchant-agreement',
      'acceptable-use',
      'refund',
      'legal/data-deletion',
      'some-new-page',
    ])
      expect(productOfPage(p), p).toBe('studio');
    // the home IS the Ebda Store page (Ruling HOME-IS-STORE-1), so the empty slug is a Store page
    for (const p of [
      '',
      'features',
      'compare',
      'compare/zid',
      'compare/shopify',
      'for/fashion',
      'for/jewellery',
    ])
      expect(productOfPage(p), p).toBe('store');
    for (const p of [
      'whatsapp',
      'legal/whatsapp-terms',
      'legal/whatsapp-privacy',
      'legal/whatsapp-dpa',
    ])
      expect(productOfPage(p), p).toBe('chat');
    // every real page has a kind (none falls through by accident)
    expect(SITE_PAGES.map(productOfPage).every(k => ['studio', 'store', 'chat'].includes(k))).toBe(
      true
    );
  });
  it('studio pages show no product bar; Store and Chat pages show theirs; the wordmark is always the studio home', () => {
    for (const lang of ['ar', 'en'] as const) {
      for (const [page, bar] of [
        ['contact', false],
        ['privacy', false],
        ['', true],
        ['features', true],
        ['compare', true],
        ['compare/zid', true],
        ['whatsapp', true],
        ['legal/whatsapp-dpa', true],
      ] as const) {
        const html = renderToStaticMarkup(<Header locale={lang} page={page} />);
        expect(html.includes('class="product-bar"'), `${lang} ${page}`).toBe(bar);
        const wm = /<a class="wordmark"[^>]*?href="([^"]+)"/.exec(html)![1];
        expect(wm.replace(/\/$/, '') || '/').toBe(lang === 'ar' ? '/' : '/en');
      }
    }
  });
  it('titles: studio pages say Ebda AI Studio, Store pages Ebda Store, Chat pages Ebda Chat', () => {
    expect(String(pageMetadata('en', 'contact', 'Contact Ebda AI Studio').title)).not.toMatch(
      /Ebda Store/
    );
    expect(String(pageMetadata('en', 'privacy', 'Privacy policy').title)).toBe(
      'Privacy policy | Ebda AI Studio'
    );
    expect(String(pageMetadata('en', 'features', 'Features').title)).toBe('Features | Ebda Store');
    expect(String(pageMetadata('ar', 'legal/whatsapp-terms', 'شروط خدمة ابدأ شات').title)).toBe(
      'شروط خدمة ابدأ شات | ابدأ شات'
    );
    expect(pageMetadata('ar', 'contact', 'تواصل').openGraph).toMatchObject({
      siteName: 'ابدأ ستوديو للذكاء الاصطناعي',
    });
  });
});

describe('names and facts (AR-STUDIO-NAME-1)', () => {
  const walk = (dir: string, out: string[] = []) => {
    for (const n of readdirSync(dir)) {
      if (
        [
          'node_modules',
          '.next',
          'out',
          'dist',
          '.git',
          'plans',
          'audits',
          'graphify-out',
        ].includes(n)
      )
        continue;
      const p = path.join(dir, n);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(tsx?|mjs|json|mdx?|txt|html)$/.test(n) && !/\.test\./.test(n)) out.push(p);
    }
    return out;
  };
  it('«ابدأ استوديو» (with the alef) appears nowhere in apps, packages or docs', () => {
    // the ruling itself quotes the old spelling; the vendored foundation brand.ts now carries the corrected values too
    const allowed = ['docs/rulings/AR-STUDIO-NAME-1.md'];
    const hits = ['apps', 'packages', 'docs']
      .flatMap(d => walk(path.join(ROOT, d)))
      .filter(f => !allowed.includes(path.relative(ROOT, f)))
      .filter(f => readFileSync(f, 'utf8').includes('ابدأ استوديو'));
    expect(hits.map(f => path.relative(ROOT, f))).toEqual([]);
  });
  it('the legal entity name is on the legal notice, not on the contact page', () => {
    for (const lang of ['ar', 'en'] as const) {
      const contact = renderToStaticMarkup(<ContactPage locale={lang} />);
      const legal = renderToStaticMarkup(<LegalPage locale={lang} page="legal" />);
      expect(contact).not.toContain(BRAND.company[lang === 'en' ? 'legalNameEn' : 'legalNameAr']);
      // COMPANY-REGISTER-1222: each language prints its registered legal name; the English page adds "trading as Ebda AI Studio"
      if (lang === 'ar') expect(legal).toMatch(/ابدأ ستوديو لتكنولوجيا المعلومات/);
      else expect(legal).toMatch(/Ebda Studio, trading as Ebda AI Studio/);
      expect(legal).toContain('322004');
    }
  });
});

describe('redirects (audit section 4)', () => {
  const rules = read('apps/marketing/public/_redirects')
    .split('\n')
    .filter(l => l.trim() && !l.startsWith('#'))
    .map(l => l.trim().split(/\s+/));
  const rule = (src: string) => rules.find(r => r[0] === src);
  const from = new Set(rules.map(r => r[0]));
  it.each([
    ['/chat', '/whatsapp/', '301'],
    ['/chat/', '/whatsapp/', '301'],
    ['/en/chat', '/en/whatsapp/', '301'],
    ['/en/chat/', '/en/whatsapp/', '301'],
    ['/login', 'https://store.ebda.app/login', '302'],
    ['/help', 'https://help.ebda.app/', '301'],
    ['/en/help', 'https://help.ebda.app/en/', '301'],
    ['/docs', 'https://docs.ebda.app/ar/', '301'],
    ['/en/docs', 'https://docs.ebda.app/', '301'],
    ['/status', 'https://status.ebda.app/', '301'],
    ['/en/status', 'https://status.ebda.app/en', '301'],
    ['/studio', '/', '301'],
    ['/en/studio', '/en/', '301'],
    ['/security.txt', '/.well-known/security.txt', '301'],
    ['/pricing', '/#pricing', '301'],
    ['/compare', '/compare/', '308'],
    ['/en/compare', '/en/compare/', '308'],
    ['/ar/compare', '/compare/', '308'],
    ['/store', '/', '301'],
    ['/en/store/', '/en/', '301'],
  ])('%s -> %s (%s), in one hop', (src, dest, code) => {
    expect(rule(src)).toEqual([src, dest, code]);
    expect(from.has(dest.split('#')[0]), 'the destination is never itself a redirect source').toBe(
      false
    );
  });
  it('the home (the Store page) is never redirected, and /signup stays', () => {
    expect(rule('/')).toBeUndefined();
    expect(rule('/en/')).toBeUndefined();
    expect(rule('/signup')).toEqual(['/signup', 'https://store.ebda.app/signup', '302']);
  });
  it('hash-forward is gone: /#pricing, /#looks and the others are sections of the home itself', () => {
    expect(existsSync(path.join(ROOT, 'apps/marketing/public/hash-forward.js'))).toBe(false);
  });
});

describe('the office (BRAND.office): About, Contact and the legal notice show it; the footer does not; JSON-LD carries a PostalAddress', () => {
  for (const lang of ['ar', 'en'] as const) {
    const o = officeInfo(lang);
    it(`${lang}: address, map link and the by-appointment meeting line come from BRAND`, () => {
      for (const [name, html] of [
        ['contact', renderToStaticMarkup(<ContactPage locale={lang} />)],
        ['legal notice', renderToStaticMarkup(<LegalPage locale={lang} page="legal" />)],
      ] as const) {
        const text = html.replace(/<[^>]+>/g, '');
        expect(text, name).toContain(o.address);
        expect(text, name).toContain(o.meeting);
        expect(html, name).toContain(`href="${o.mapUrl}"`);
        // a virtual office: nothing implies walk-in hours
        expect(text, name).not.toMatch(
          /walk-in|opening hours|office hours|ساعات (?:العمل|الزيارة)/i
        );
      }
      expect(o.meeting).toMatch(lang === 'ar' ? /بميعاد سابق/ : /by appointment only/);
      // the footer keeps email and WhatsApp only
      expect(renderToStaticMarkup(<Footer locale={lang} />)).not.toContain(o.address);
      expect(siteFooterHtml(lang, '', 2026)).not.toContain(o.address);
    });
  }
  it('Organization JSON-LD (studio home, Store, Chat) has a PostalAddress in Cairo, EG and the founding date', () => {
    for (const lang of ['ar', 'en'] as const) {
      const graphs = [studioJsonLd(lang), jsonLd(lang), whatsappJsonLd(lang, [])].flatMap(
        g => g['@graph'] as Record<string, unknown>[]
      );
      const orgs = graphs.filter(n => n['@id'] === 'https://ebdaaistudio.com/#organization');
      expect(orgs.length).toBe(3);
      for (const org of orgs) {
        expect(org.address).toMatchObject({
          '@type': 'PostalAddress',
          streetAddress: BRAND.office.addressEn,
          addressLocality: 'Cairo',
          addressRegion: 'Cairo',
          addressCountry: 'EG',
        });
        expect(org.foundingDate).toBe('2026'); // year only (COMPANY-INFO-1222)
        // name is the marketing name, legalName the registered entity (LEGAL-NAME-2)
        expect(org.name).toBe('Ebda AI Studio');
        // LEGALNAME-ARABIC-1: English prints the Arabic legal name followed by "trading as Ebda AI Studio"
        expect(org.legalName).toBe(
          lang === 'ar'
            ? BRAND.company.legalNameAr
            : `${BRAND.company.legalNameEn}, trading as ${BRAND.company.shortNameEn}`
        );
      }
    }
  });
});

describe('services (BRAND.services): studio home and About render all three, separate from the products', () => {
  const ids = ['software', 'ai', 'training'];
  it('BRAND holds the three, benefit lines only (no prices)', () => {
    expect(BRAND.services.map(s => s.id)).toEqual(ids);
    for (const s of BRAND.services) {
      expect(`${s.ar} ${s.en} ${s.benefitAr} ${s.benefitEn}`).not.toMatch(/EGP|جنيه|ج\.م|\d{2,}/);
      expect(s.benefitAr.length).toBeGreaterThan(8);
    }
  });
  for (const lang of ['ar', 'en'] as const) {
    it(`${lang}: About shows every service from BRAND; the home shows none and links once to the company site (DOMAIN-SPLIT-CLEAN-1)`, () => {
      const home = renderToStaticMarkup(<Home locale={lang} />);
      // company and services content belongs to ebdaaistudio.com: the home carries no service grid, only one plain link there
      // (visible page only: the Organization JSON-LD node keeps its services until the wider domain move)
      const main = home.slice(home.indexOf('<main'), home.indexOf('</main>'));
      expect(main).not.toContain('data-service="');
      for (const s of serviceInfo(lang)) expect(main, `home ${s.id}`).not.toContain(s.benefit);
      // the company site is reached from the footer and the menu only (HOME-IS-STORE-1)
      expect((main.match(/href="https:\/\/ebdaaistudio\.com/g) ?? []).length).toBe(0);
      expect(home).toMatch(/href="https:\/\/ebdaaistudio\.com/);
    });
    it(`${lang}: Organization JSON-LD lists the services as knowsAbout and makesOffer (Service, no price)`, () => {
      const orgs = [studioJsonLd(lang), jsonLd(lang), whatsappJsonLd(lang, [])]
        .flatMap(g => g['@graph'] as Record<string, unknown>[])
        .filter(n => n['@id'] === 'https://ebdaaistudio.com/#organization');
      expect(orgs.length).toBe(3);
      for (const org of orgs) {
        expect(org.knowsAbout).toEqual(
          serviceInfo(lang).flatMap(s => [s.name, ...s.items.map(i => i.name)])
        );
        const offers = org.makesOffer as { itemOffered: { '@type': string; name: string } }[];
        expect(offers.map(o => o.itemOffered['@type'])).toEqual(Array(3).fill('Service'));
        expect(JSON.stringify(offers)).not.toMatch(/price/i);
      }
    });
  }
});

describe('office (BRAND.office): the head office as the commercial register prints it', () => {
  it('COMPANY-REGISTER-1222: exact address in both languages, Western digits', () => {
    expect(BRAND.office.addressAr).toBe(
      'القاهرة، مصر الجديدة، الوحدة (U)، الكائنة في 2 شارع الماظة الرئيسي بالتقاطع مع شارع الثورة الرئيسي، الدور الثامن'
    );
    expect(BRAND.office.addressEn).toBe(
      'Unit (U), 2 Almaza Main Street, at the intersection with El Thawra Main Street, 8th floor, Heliopolis, Cairo, Egypt'
    );
  });
});

describe('office (BRAND.office): the studio has one office, so no "branch" wording', () => {
  it('no فرع / فروع / branch in any office string', () => {
    const text = Object.values(BRAND.office).join(' ');
    expect(text).not.toMatch(/فرع|فروع|branch/i);
  });
});
