/**
 * apps/marketing (ebda.app): nav, hero, section order, hreflang, trust surface,
 * pricing placeholders and brand hygiene. Renders the real components to static HTML.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BRAND, productBar } from '../../packages/shared/src/brand';
import { Home } from '../../apps/marketing/src/components/Home';
import { LegalPage } from '../../apps/marketing/src/components/LegalPage';
import { COPYRIGHT_YEAR } from '../../apps/marketing/src/lib/copyright-year';
import { FeaturesPage } from '../../apps/marketing/src/components/FeaturesPage';
import sitemap from '../../apps/marketing/src/app/sitemap';
import { pageMetadata, jsonLd } from '../../apps/marketing/src/lib/seo';
import { PLANS, PRICING_PUBLISHED } from '../../apps/marketing/src/lib/plans';
import {
  LEGAL_SLUGS,
  DEMO_STORES,
  SECTION_ORDER,
  LOGIN_URL,
  SIGNUP_URL,
} from '../../apps/marketing/src/lib/site';
import {
  LEGAL_POLICIES,
  LEGAL_DOC_TITLE,
  LEGAL_DOC_SLUG,
  currentLegalVersion,
  formatLegalDate,
  type LegalDocKey,
} from '../../packages/shared/src/legal';
import { COPY } from '../../apps/marketing/src/lib/content';

const DOC_OF: Record<(typeof LEGAL_SLUGS)[number], LegalDocKey> = {
  legal: 'legal',
  privacy: 'privacy',
  terms: 'terms',
  'merchant-agreement': 'merchant',
  'acceptable-use': 'acceptableUse',
};

const pub = (f: string) =>
  readFileSync(path.resolve(__dirname, '../../apps/marketing/public', f), 'utf8');
const ar = renderToStaticMarkup(<Home locale="ar" />);
const en = renderToStaticMarkup(<Home locale="en" />);

describe('marketing nav', () => {
  it('names the product (not the studio) in both marketing page titles', () => {
    expect(pageMetadata('ar', 'store').title).toContain('ابدأ ستور');
    expect(pageMetadata('en', 'store').title).toContain('Ebda Store');
    // the product leads and the studio is not named in the title (the brand line is in OG + JSON-LD)
    for (const l of ['ar', 'en'] as const) {
      const t = String(pageMetadata(l, 'store').title);
      expect(t.length).toBeLessThanOrEqual(60);
      expect(t).not.toMatch(/Ebda AI Studio|ابدأ ستوديو/);
    }
  });
  it('the Store page carries the product bar: five links in page order, one hop each (en)', () => {
    const bar = en.match(/<ul class="product-links">.*?<\/ul>/s)![0];
    const links = [...bar.matchAll(/<a [^>]*?href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    expect(links.map(m => m[2])).toEqual([
      'How it works',
      'Templates',
      'Features',
      'Pricing',
      'FAQ',
    ]);
    // anchors are written /en/#id: the home IS the Store page (Ruling HOME-IS-STORE-1), so a click costs no redirect hop. next/link
    // drops the slash outside a Next build (trailingSlash is a build flag), so compare without it and pin the data separately.
    const bare = (h: string) => h.replace(/\/(#|$)/, '$1');
    expect(links.map(m => bare(m[1]))).toEqual([
      '/en#journey',
      '/en/features#looks',
      '/en/features',
      '/en#pricing',
      '/en#faq',
    ]);
    expect(productBar('store', 'en').links.map(l => l.path)).toEqual([
      '/en/#journey',
      '/en/features/#looks',
      '/en/features/',
      '/en/#pricing',
      '/en/#faq',
    ]);
    // every anchor target exists on the page, in the same order as the sections
    const at = (id: string) => en.indexOf(`<section id="${id}"`);
    // the Templates link points at /features#looks (HOME-SHORTER-1221), so only the anchors on this page are checked here
    const pos = links
      .filter(m => m[1].includes('#') && !m[1].includes('/features'))
      .map(m => at(m[1].split('#')[1]));
    expect(pos.every(p => p > 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
  });
  it('header: the master brand lockup plus a Products menu naming the live products only (Ebda Store, Ebda Chat; BRAND-ARCH-1, SITES-NO-CRM-ERP-1)', () => {
    for (const [html, studio, store, wa] of [
      [ar, 'ابدأ ستوديو للذكاء الاصطناعي', 'ابدأ ستور', 'ابدأ شات'],
      [en, 'Ebda AI Studio', 'Ebda Store', 'Ebda Chat'],
    ] as const) {
      const wm = html.match(/<a class="wordmark".*?<\/a>/s)![0];
      expect(wm).toContain(`>${studio}</span>`);
      // the bar is a flat row: Store, Chat, Pricing, Help (no mega-menu)
      const bar = html.match(/<ul class="nav-links">(.*?)<\/ul>/s)![1];
      const names = [...bar.matchAll(/<li><a [^>]*>([^<]+)/g)].map(m => m[1]);
      expect(names.slice(0, 2)).toEqual([store, wa]);
      expect(names).toHaveLength(4);
      expect(html).not.toMatch(/data-coming-soon|\b(CRM|ERP)\b/);
    }
  });
  it('footer: the A-store-for column links every vertical page and no comparison (COMPARE-OFF-MAIN-1 supersedes the Compare column of MKT-1130-NAV-1)', () => {
    for (const html of [ar, en]) {
      const footer = html.match(/<footer class="site-footer.*?<\/footer>/s)![0];
      expect(footer).not.toMatch(/\/compare/);
      expect(footer.match(/href="[^"]*\/for\/[a-z]+\/?"/g)).toHaveLength(5);
    }
  });
  it('Log in lists each product login; the Store page CTA is its own signup (NAV-CTA-1: product pages keep their CTA)', () => {
    expect(LOGIN_URL).toBe('https://store.ebda.app/login');
    expect(SIGNUP_URL).toBe('https://store.ebda.app/signup');
    for (const html of [ar, en]) {
      // the conversion path continues in the SAME tab (audit UI-15): no target, no new-tab note
      expect(html).toMatch(/<a href="https:\/\/store\.ebda\.app\/login">/);
      // a Store page logs in to the Store only (the studio's own pages list both products)
      expect(html).not.toContain('chat.ebda.app');
      // the Store's CTA is the header's own (one primary action); the product bar does not repeat it
      expect(html).toMatch(
        /<a href="https:\/\/store\.ebda\.app\/signup(\?lang=en)?" class="btn btn-primary header-start">/
      );
      expect(html).not.toContain('product-cta');
    }
    expect(en).toContain('>Log in<');
    expect(en).toContain('>Open your store<');
    expect(ar).toContain('>افتح متجرك<');
  });
  it('has a language toggle between / and /en', () => {
    expect(ar).toMatch(/href="\/en\/?"[^>]*hrefLang="en"|hrefLang="en"[^>]*href="\/en\/?"/i);
    expect(en).toMatch(/href="\/"[^>]*hrefLang="ar"|hrefLang="ar"[^>]*href="\/"/i);
  });
});

describe('marketing hero and structure', () => {
  it('shows the hero in each locale (Egyptian Arabic at /, English at /en)', () => {
    // Ruling HOME-HEADLINE-A-1
    expect(ar).toContain('عميلك يطلب بنفسه، والذكاء الاصطناعي يشتغل معاك.');
    expect(en).toContain('Customers order for themselves. The AI works alongside you.');
    // the plain promise stays in the first screen: zero commission. "In minutes" has no timed proof, so no page says it (book audit, row 12)
    expect(ar).toContain('عمولة على طلباتك');
    expect(en).toContain('commission on your orders');
    // No English sentence on the Arabic hero any more (R-EBDA-COPY-1).
    expect(ar).not.toContain('Your business, your store');
  });
  it('hero = the AI-native promise, one sentence of concrete jobs, ONE main button and one quiet link, the phone, three facts, the product running around it (AI-NATIVE-POSITIONING-1, HOME-MORE-TECH-1)', () => {
    for (const [html, h1, job] of [
      [ar, 'عميلك يطلب بنفسه، والذكاء الاصطناعي يشتغل معاك.', 'يكتب عنوان منتجك في جوجل'],
      [
        en,
        'Customers order for themselves. The AI works alongside you.',
        'writes your product’s Google title',
      ],
    ] as const) {
      const hero = html.match(
        /<section class="hero ebda-hero-night ebda-tech band-dark".*?<\/section>/s
      )![0];
      expect(hero).toContain(h1);
      expect(hero).toContain(job);
      expect(hero.match(/class="btn btn-primary btn-lg"/g)).toHaveLength(1);
      expect(hero).toContain(`href="${SIGNUP_URL}${html === en ? '?lang=en' : ''}"`);
      // the main button, the free-setup line's WhatsApp link and ONE quiet link to a live demo store, nothing else (book audit, changes 1, 2 and 5)
      expect(hero.match(/<a /g)).toHaveLength(3);
      expect(hero).toMatch(/<p class="setup-help">[^<]+<a href="https:\/\/wa\.me\/\d+\?text=/);
      expect(hero).toContain('href="https://storedemo.myebda.com/');
      expect(hero).not.toContain('href="#ainative"');
      // the notices around the phone are samples, and the hero says so outside the aria-hidden visual
      expect(hero).toMatch(/data-sample-label="">(مثال توضيحي|Example only)/);
      // the product's own new-order push notifications around the phone: three at most, the admin's wording («طلب جديد» / "New order", then
      // "<number> من <customer> — <total> EGP"), no AI-job chips and no parcel chip (the "feels AI-made" pass)
      // (NOTICE-ONE-LOOK-1: the one foundation `.ebda-notice`, "<customer> · <total>" under the title; no AI-job chip)
      expect(hero.match(/<li class="ebda-notice"/g)).toHaveLength(3);
      expect(hero).not.toContain('data-ev="ai"');
      expect(hero).toMatch(
        /(طلب جديد|New order)<\/b><span>[^<]+ · (EGP \d{1,3}(,\d{3})*|\d{1,3}(,\d{3})* ج\.م)<\/span>/
      );
      // the phone image is the largest paint: eager and high priority, with its size (no layout shift)
      expect(hero).toMatch(/<img [^>]*loading="eager"/);
      expect(hero).toMatch(/<img [^>]*fetchPriority="high"/);
      // the price fact comes from the plan catalogue; the payment and shipping line sits right under the hero
      expect(hero).toContain('1,490');
      expect(hero).toContain('class="wrap ebda-strip"');
      // Ruling STORE-IPHONE-1: /store keeps its iPhone (the hero phone shows the finished store); no raster crop of a demo store, no pill chips
      expect(hero).toContain('hero-phone');
      expect(hero).toContain('/devices/dahab-story-4-900.webp');
      expect(hero).not.toMatch(/class="shot"|\/shots\/|hero-chip|dynamic-island/);
      expect(hero.match(/<dt>/g)).toHaveLength(3); // the three facts: hairline strip, plain numerals
      // the retired hero furniture is gone: particles, poster, studio kicker, slug pill
      expect(hero).not.toMatch(/nile|hero-poster|hero-brand|slug-pill|<canvas/);
      expect(hero).not.toMatch(/ابدأ ستوديو للذكاء|Ebda AI Studio/);
    }
  });
  it('the retired sections are gone; the iPhone story stays and its frames ship (approved audit S8, Ruling STORE-IPHONE-1)', () => {
    for (const html of [ar, en]) {
      expect(html).not.toMatch(
        /id="breakout"|id="about"|id="how"|bo-ring|steps4|story-strip|story-bar/
      );
      expect(html).not.toContain('id="story"');
    }
    // HOME-SHORTER-1221: the iPhone story and the template picker moved to /features
    for (const l of ['ar', 'en'] as const) {
      const f = renderToStaticMarkup(<FeaturesPage locale={l} />);
      expect(f).toContain('id="story"');
      expect(f).toContain('id="looks"');
      for (const n of [1, 2, 3, 4]) expect(f).toContain(`/devices/dahab-story-${n}-900.webp`);
    }
    const dev = path.resolve(__dirname, '../../apps/marketing/public/devices');
    for (const n of [1, 2, 3, 4])
      for (const ext of ['avif', 'webp'])
        expect(existsSync(`${dev}/dahab-story-${n}-900.${ext}`)).toBe(true);
    // the /shots crops of the v2 grid are gone (the templates are the picker below)
    for (const dir of ['public/shots', 'src/components/ShotFrame.tsx'])
      expect(existsSync(path.resolve(__dirname, '../../apps/marketing', dir))).toBe(false);
    for (const f of [
      'src/components/Breakout.tsx',
      'src/components/NileNight.tsx',
      'src/lib/device-shots.ts',
      'scripts/storefront-capture',
    ])
      expect(existsSync(path.resolve(__dirname, '../../apps/marketing', f))).toBe(false);
  });
  it('templates: five demo stores stay linked and the three looks of each stay in the content', () => {
    for (const lang of ['ar', 'en'] as const)
      for (const [tpl, { host, looks }] of Object.entries(DEMO_STORES)) {
        expect(COPY[lang].looks.items[tpl]).toHaveLength(3);
        expect(looks).toHaveLength(3);
        expect(host.startsWith('storedemo')).toBe(true);
      }
  });
  it('shows the looks picker: 5 template tabs, Qamar rendered, every phone labelled illustrative', () => {
    for (const [html, badge, lang] of [
      [ar, 'مثال توضيحي', 'ar'],
      [en, 'Example only, Arabic store', 'en'],
    ] as const) {
      expect(html).not.toContain('id="looks"');
      const f = renderToStaticMarkup(<FeaturesPage locale={lang} />);
      const s = f.match(/<section id="looks".*?<section[^>]*data-theme/s)![0];
      expect(s.match(/role="tab"/g)).toHaveLength(5);
      expect(s).toContain('role="tablist"');
      expect(s).toMatch(
        /aria-selected="true"[^>]*id="looks-tab-qamar"|id="looks-tab-qamar"[^>]*aria-selected="true"/
      );
      expect(s.match(new RegExp(`<span class="look-badge">${badge}</span>`, 'g'))).toHaveLength(3);
      for (const l of ['a', 'b', 'c']) expect(s).toContain(`id="ph-qamar-${l}"`);
      // photos are files, never inlined
      expect(s).toContain('/looks/img/qa__hero.webp');
      expect(s).not.toContain('base64');
      // one "open the live store" link per look (Qamar is the rendered tab), and #demo kept as an anchor here
      for (const l of ['atelier', 'lookbook', 'vitrine'])
        expect(s).toContain(`href="https://storedemo.myebda.com/${lang}?look=qamar.${l}"`);
      expect(s).toContain('id="demo"');
    }
    // the looks fetch is extensionless: Workers Static Assets 307-redirect /looks/x.html to /looks/x
    const showcase = readFileSync(
      path.resolve(__dirname, '../../apps/marketing/src/components/LooksShowcase.tsx'),
      'utf8'
    );
    expect(showcase).toContain('fetch(`/looks/${id}`)');
    expect(showcase).not.toMatch(/fetch\([^)]*\.html/);
  });
  it('renders sections in the exact required order', () => {
    // approved audit S3: how it works (story), templates, everything to sell, AI, 3D, pricing, FAQ, close; payments are the strip under the hero
    const expected = ['journey', 'features', 'ainative', 'pricing', 'faq', 'start'];
    expect([...SECTION_ORDER]).toEqual(expected);
    for (const html of [ar, en]) {
      const ids = [...html.matchAll(/<section id="([a-z0-9]+)" class="(?:section|story)[" ]/g)].map(
        m => m[1]
      );
      expect(ids).toEqual(expected);
    }
  });
  it('the home journey is boxless v2.2 (DESIGN-V22-1): 4 text steps, one gold line, no border, fill or shadow on a step', () => {
    for (const html of [ar, en]) {
      const ol = html.match(/<ol class="jr"[^>]*>.*?<\/ol>/s)![0];
      expect(ol.match(/<li /g)).toHaveLength(4);
      expect(ol.match(/class="jr-line"/g)).toHaveLength(3);
    }
    const css = readFileSync(
      path.resolve(__dirname, '../../apps/marketing/src/app/globals.css'),
      'utf8'
    );
    const rule = css.match(/\n\.jr > li \{[^}]*\}/)![0];
    expect(rule).not.toMatch(/border|background|box-shadow|padding:/);
  });
  it('has landmarks: one h1, one main, header, footer, nav', () => {
    for (const html of [ar, en]) {
      expect(html.match(/<h1/g)).toHaveLength(1);
      expect(html.match(/<main/g)).toHaveLength(1);
      expect(html).toContain('<header');
      expect(html).toContain('<footer');
    }
  });
  it('is Arabic RTL at / and English LTR at /en (lang/dir live in the shell)', () => {
    const shell = readFileSync(
      path.resolve(__dirname, '../../apps/marketing/src/components/RootShell.tsx'),
      'utf8'
    );
    expect(shell).toContain("dir={locale === 'ar' ? 'rtl' : 'ltr'}");
    expect(
      readFileSync(path.resolve(__dirname, '../../apps/marketing/src/app/(ar)/layout.tsx'), 'utf8')
    ).toContain('locale="ar"');
    expect(
      readFileSync(
        path.resolve(__dirname, '../../apps/marketing/src/app/(en)/en/layout.tsx'),
        'utf8'
      )
    ).toContain('locale="en"');
  });
});

describe('marketing honesty', () => {
  const section = (h: string) => h.match(/<section id="pricing".*?<\/section>/s)![0];
  it('pricing shows the locked EGP prices in both languages, driven by one config', () => {
    expect(PRICING_PUBLISHED).toBe(true);
    expect(PLANS.map(p => p.price?.amountMinor)).toEqual([149000, 349000, 999000]);
    for (const html of [en, ar]) {
      const s = section(html).replace(/[\s\u00a0\u202f,٬،.]/g, '');
      // Latin or Arabic-Indic digits: 1,490 / 3,490 / 9,990 per month
      expect(s).toMatch(/1490|١٤٩٠/);
      expect(s).toMatch(/3490|٣٤٩٠/);
      expect(s).toMatch(/9990|٩٩٩٠/);
    }
    expect(section(en)).not.toContain('Pricing coming soon');
    expect(section(ar)).not.toContain('السعر قريبًا');
  });
  it('each plan card links to signup with its plan and both intervals', () => {
    for (const html of [en, ar]) {
      const s = section(html);
      const lang = html === en ? '&amp;lang=en' : '';
      for (const id of ['basic', 'growth', 'business']) {
        expect(s).toContain(`href="${SIGNUP_URL}?plan=${id}&amp;interval=month${lang}"`);
        expect(s).toContain(`href="${SIGNUP_URL}?plan=${id}&amp;interval=year${lang}"`);
      }
    }
    expect(section(en)).toContain('Start with Growth');
    expect(section(ar)).toContain('ابدأ بباقة النمو');
    expect(section(ar)).toContain('ابدأ بالباقة الأساسية');
    expect(section(ar)).not.toContain('بباقة الأساسية');
  });
  it('the strap under the hero names only providers a merchant can switch on today, in two quiet rows that never move (MKT-PROVIDER-STRIP-2, replacing MKT-NO-PROVIDER-STRIP-1 of 2026-11-30); no "coming soon" in pricing', () => {
    // the old separate payments section and its /logos/ rail stay gone; the strap is one block inside the night hero
    for (const html of [en, ar]) {
      expect(html).not.toContain('id="payments"');
      expect(html).not.toContain('/logos/');
      const strip = html.match(/<div class="wrap ebda-strip".*?<\/ul><\/div><\/div>/s)![0];
      expect(strip.match(/class="ebda-strip-row"/g)).toHaveLength(2);
      const ids = [...strip.matchAll(/src="\/providers\/([a-z]+)\.webp"/g)].map(m => m[1]);
      // InstaPay is built in; Paymob, Kashier and FawryPay need the merchant's own account (the chip says so); the four carriers have adapters
      expect(ids).toEqual([
        'instapay',
        'paymob',
        'kashier',
        'fawry',
        'bosta',
        'shipblu',
        'mylerz',
        'aramex',
      ]);
      for (const id of ids)
        expect(
          existsSync(path.resolve(__dirname, `../../apps/marketing/public/providers/${id}.webp`)),
          id
        ).toBe(true);
      // never auto-scrolling, and no provider that is not available at all
      expect(strip).not.toMatch(/marquee|animation|geidea|stripe|paypal|vodafone/i);
      for (const name of [
        'InstaPay',
        'Paymob',
        'Kashier',
        'FawryPay',
        'Bosta',
        'ShipBlu',
        'Mylerz',
        'Aramex',
      ])
        expect(strip).toContain(`alt="${name}"`);
    }
    // "coming soon" now exists, honestly, for registry items (capability-registry.ts), but never in the
    // payments or pricing sections, and never as the pricing placeholder
    for (const [html, soon] of [
      [en, /coming soon/i],
      [ar, /قريبًا/],
    ] as const)
      for (const id of ['pricing']) {
        expect(html.match(new RegExp(`<section id="${id}".*?</section>`, 's'))![0]).not.toMatch(
          soon
        );
      }
    expect(ar).not.toContain('السعر قريب');
  });
  it('the pricing table is built from the shared plan catalogue (every public limit)', () => {
    const s = en.match(/<table class="compare">.*?<\/table>/s)![0];
    for (const label of [
      'Orders a month',
      'Team members',
      'Stores',
      'Win back shoppers who left their cart',
      'Analytics',
      'Support',
    ])
      expect(s).toContain(label);
    expect(s).toContain('EGP 13,410');
    expect(s).toContain('EGP 89,910');
  });
  it('footer ownership line, studio credit and Western digits everywhere', () => {
    // one footer on every page: the studio's brand column and a (c) line, never a per-product ownership sentence
    // the footer's year comes from one source (COPYRIGHT_YEAR), never from the clock: this assertion read the calendar
    // and so disagreed with the footer the moment the year rolled over
    const year = COPYRIGHT_YEAR;
    expect(en).toContain(`© ${year} Ebda AI Studio. All rights reserved.`);
    expect(ar).toContain(`© ${year} ابدأ ستوديو للذكاء الاصطناعي. كل الحقوق محفوظة.`);
    expect(en).toContain('<p class="sf-mission">Your doorway to starting your business.</p>');
    // no Arabic-Indic digits anywhere on either home page or any legal page
    expect(ar).not.toMatch(/[٠-٩]/);
    expect(en).not.toMatch(/[٠-٩]/);
    for (const l of ['ar', 'en'] as const)
      for (const page of LEGAL_SLUGS)
        expect(renderToStaticMarkup(<LegalPage locale={l} page={page} />)).not.toMatch(/[٠-٩]/);
    // 3D product models: included on every plan
    const row = en.match(/<tr><th scope="row">3D product models<\/th>.*?<\/tr>/s)![0];
    expect(row.match(/class="yes"/g)).toHaveLength(3);
  });
  it('the legal notice and terms name the operator without a personal name', () => {
    const ln = renderToStaticMarkup(<LegalPage locale="en" page="legal" />);
    expect(ln).toContain(
      // COMPANY-INFO-1222 + STORE-LEGAL-LINE-1222: the registered English name and legal form, then "trading as Ebda AI Studio"
      'The Service is a technology platform owned and operated by Ebda Studio, One-Person Limited Liability Company, trading as Ebda AI Studio'
    );
    const lar = renderToStaticMarkup(<LegalPage locale="ar" page="terms" />);
    expect(lar).toContain('اتفاق بينك وبين ابدأ ستوديو');
    for (const l of ['ar', 'en'] as const)
      for (const page of LEGAL_SLUGS) {
        const h = renderToStaticMarkup(<LegalPage locale={l} page={page} />);
        expect(h).not.toMatch(/Ahmad|أحمد|Sharaf|شرف/);
      }
  });
  it('the story moved to /features (HOME-SHORTER-1221); the 3D band lives on /features only (book audit, row 13); the Chat band is not here', () => {
    for (const html of [ar, en]) {
      expect(html).not.toMatch(/id="model3d"/);
      expect(html).toContain('id="journey"');
      expect(html).not.toContain('id="story"');
      expect(html).not.toMatch(/class="wa-teaser"/);
    }
  });
  it('AI section (claims trimmed to proven live): one rebuilt product screen labelled as an example, showing only the Google title, no unproven claims', () => {
    for (const html of [ar, en]) {
      const ai = html.match(/<section id="ainative".*?<\/section>/s)![0];
      expect(ai.match(/class="ebda-screen"/g)).toHaveLength(1);
      expect(ai).not.toMatch(/ai-console|ai-pill|class="ai-ex"|<details/);
      // only the Google title is shown (both languages), and it is labelled an example, not a real result
      expect(ai.match(/class="ebda-screen-chip"/g)).toHaveLength(2);
      expect(ai.match(/class="adm-note"/g)).toHaveLength(1);
      expect(ai).toMatch(html === ar ? /مثال توضيحي/ : /illustrative example/i);
      expect(ai).toMatch(html === ar ? /عنوان جوجل/ : /Google title/);
      // nothing proven-not-live: description, English name, answers for search engines, receipts, invented delivery, merchant assistant
      expect(ai).not.toMatch(
        /الوصف|وصف جوجل|Google description|Description|إيصال|receipt|MCP|merchant-mcp|ملا|fills in|الخليج|Gulf/i
      );
      expect(ai).not.toMatch(/admin_[a-z_]+|<picture|[٠-٩]/);
    }
  });
  it('pricing: three stacked cards (no tab switcher that hides two prices) and the comparison collapsed in a details', () => {
    for (const html of [ar, en]) {
      const pr = html.match(/<section id="pricing".*?<\/section>/s)![0];
      expect(pr).not.toMatch(/name="plan-pick"|class="plan-pick"/);
      expect(pr.match(/class="plan"/g)).toHaveLength(3);
      expect(pr).toMatch(
        /<details class="compare-details"><summary>(قارن الباقات|Compare plans)<\/summary>/
      );
      expect(pr).not.toMatch(/<details class="compare-details" open/);
    }
  });
  it("plan bullets are plain words and match each plan's real entitlements", () => {
    const all = JSON.stringify(PLANS.map(p => p.features));
    expect(all).not.toMatch(/MCP|API|CSV|Powered by|مدعوم من/);
    const bullets = (id: string, l: 'en' | 'ar') => PLANS.find(p => p.id === id)!.features[l];
    // basic: no cart recovery, no badge removal, no priority support in its limits => none promised
    expect(bullets('basic', 'en').join('|')).not.toMatch(/cart|badge|Priority/);
    expect(bullets('growth', 'en')).toContain('Win back shoppers who left their cart');
    expect(bullets('growth', 'en')).toContain('Remove the Ebda Store badge from your store');
    // every plan has the same support, so no card names a support level (GROWTH-SUPPORT-SAME-1222)
    expect(all).not.toMatch(/support|دعم/i);
    for (const p of PLANS) {
      expect(p.features.en).toHaveLength(4);
      expect(p.features.ar).toHaveLength(4);
      // every promise is backed by the plan's limits
      if (p.features.en.some(f => /cart/.test(f)))
        expect(p.limits.abandonedCartAutomation).toBe(true);
      if (p.features.en.some(f => /badge/.test(f))) expect(p.limits.brandingRemoval).toBe(true);
    }
  });
  it('features: two hands-on hero features each with a visual, then one link to the rest', () => {
    for (const html of [ar, en]) {
      const f = html.match(/<section id="features".*?<\/section>/s)![0];
      expect(f.match(/class="fx-card"/g)).toHaveLength(2);
      for (const k of ['editor', 'orders']) expect(f).toContain(`data-feature="${k}"`);
      expect(f).not.toContain('data-feature="ai"');
      expect(f.match(/class="fx-visual[^"]*" role="img" aria-label="[^"]+"/g)).toHaveLength(2);
      expect(f).not.toContain('feature-list'); // the tidy pass: two visuals and one link, the rest lives on /features
      expect(f).not.toMatch(/<svg[^>]*class="[^"]*illustration/);
    }
  });
  it('shows WhatsApp as a button only in the header, FAQ and close: wa.me link, icon + label, no number written (MKT-11)', () => {
    for (const html of [ar, en]) {
      const header = html.match(/<header class="site-header".*?<\/header>/s)![0];
      const faq = html.match(/<section id="faq".*?<\/section>/s)![0];
      const close = html.match(/<section id="start".*?<\/section>/s)![0];
      for (const part of [header, faq, close]) {
        // every link opens with a ready message that names the page (book audit, change 1)
        expect(part).toMatch(
          /<a href="https:\/\/wa\.me\/201514191411\?text=[^"]{20,}"[^>]*aria-label="[^"]+"/
        );
        expect(part).toContain('class="wa-icon"');
        expect(part).toMatch(/class="wa-label">(واتساب|WhatsApp)</);
        // the number is never rendered as text or inside an accessible name; only the wa.me href carries it
        const noHref = part.replace(/href="https:\/\/wa\.me\/201514191411\?text=[^"]*"/g, '');
        expect(noHref).not.toMatch(/201514191411|151 419 1411|wa-num/);
      }
    }
    expect(ar).toContain('>واتساب<');
    expect(en).toContain('>WhatsApp<');
  });
  it('ships every template fragment and photo it references', () => {
    for (const t of ['qamar', 'souq', 'jasmine', 'lamma', 'dahab']) {
      const frag = pub(`looks/${t}.html`);
      expect(frag.split('<!--look-->')).toHaveLength(4);
      expect(frag).not.toContain('base64');
      for (const m of frag.matchAll(/\/looks\/img\/([\w-]+\.webp)/g))
        expect(
          existsSync(path.resolve(__dirname, '../../apps/marketing/public/looks/img', m[1]))
        ).toBe(true);
    }
  });
  it('prices use Western digits and ج.م on the Arabic page', () => {
    const s = ar.match(/<section id="pricing".*?<\/section>/s)![0];
    expect(s).toContain('1,490 ج.م');
    expect(s).not.toMatch(/[٠-٩]/);
  });
  it('no customer-facing surface names the old operator or links whisky11.com; JSON-LD names Ebda AI Studio', () => {
    const pages = LEGAL_SLUGS.flatMap(page =>
      (['ar', 'en'] as const).map(l => renderToStaticMarkup(<LegalPage locale={l} page={page} />))
    );
    for (const html of [ar, en, ...pages]) expect(html).not.toMatch(/whisky/i);
    const org = jsonLd('en')['@graph'][0] as Record<string, unknown>;
    expect(org.name).toBe('Ebda AI Studio');
    expect(org.alternateName).toBe('ابدأ ستوديو للذكاء الاصطناعي');
    expect(org.url).toBe('https://ebdaaistudio.com'); // the one Organization is the company site's
    expect(org).not.toHaveProperty('parentOrganization');
    expect(JSON.stringify(org)).not.toMatch(/whisky/i);
  });
  it('the about page is on the company site only (DOMAIN-SPLIT-CLEAN-1): no route here, not in the sitemap, every old form is one hop away', () => {
    const urls = sitemap().map(e => e.url);
    expect(urls.filter(u => /\/about\/?$/.test(u))).toEqual([]);
    expect(existsSync(path.join(process.cwd(), 'apps/marketing/src/app/(ar)/about'))).toBe(false);
    expect(existsSync(path.join(process.cwd(), 'apps/marketing/src/app/(en)/en/about'))).toBe(
      false
    );
    const redirects = readFileSync(
      path.join(process.cwd(), 'apps/marketing/public/_redirects'),
      'utf8'
    );
    const target = (from: string) =>
      redirects
        .split('\n')
        .find(l => l.split(/\s+/)[0] === from)
        ?.split(/\s+/);
    const company = `https://${BRAND.hosts.company}`;
    for (const from of [
      '/about',
      '/about/',
      '/ar/about',
      '/ar/about/',
      '/about-us',
      '/about-us/',
      '/ar/about-us',
      '/ar/about-us/',
    ])
      expect(target(from), from).toEqual([from, `${company}/about/`, '301']);
    for (const from of ['/en/about', '/en/about/', '/en/about-us', '/en/about-us/'])
      expect(target(from), from).toEqual([from, `${company}/en/about/`, '301']);
  });
  it('shows no named merchant or invented quote until one has a live store', () => {
    expect(en).not.toContain('data-testid="first-merchant"');
    expect(en).not.toContain('ameliaaurum.com');
    expect(en).not.toMatch(/<blockquote/);
  });
});

describe('marketing SEO and trust surface', () => {
  it('emits hreflang alternates + canonical per locale', () => {
    const a = pageMetadata('ar', '').alternates!;
    expect(a.languages).toEqual({ ar: '/', en: '/en', 'x-default': '/' });
    expect(a.canonical).toBe('/');
    expect(pageMetadata('en', '').alternates!.canonical).toBe('/en');
    const h = pageMetadata('ar', '', 'x', 'y', 'studio').alternates!;
    expect(h.languages).toEqual({ ar: '/', en: '/en', 'x-default': '/' });
    expect(h.canonical).toBe('/');
    expect(pageMetadata('en', 'privacy').alternates!.languages).toMatchObject({
      ar: '/privacy',
      en: '/en/privacy',
    });
  });
  it('JSON-LD has Organization, WebSite, SoftwareApplication, FAQPage and no ratings', () => {
    const g = jsonLd('en')['@graph'];
    expect(g.map(n => n['@type'])).toEqual([
      'Organization',
      'Brand',
      'WebSite',
      'SoftwareApplication',
      'FAQPage',
    ]);
    expect(JSON.stringify(g)).not.toMatch(/aggregateRating|ratingValue|"review"/i);
    expect(en).toContain('application/ld+json');
  });
  it('security.txt has Contact, a future Expires within a year, Canonical', () => {
    const t = pub('.well-known/security.txt');
    expect(t).toContain('Contact: mailto:security@ebda.app');
    const exp = new Date(/^Expires: (.+)$/m.exec(t)![1]).getTime();
    const now = Date.now();
    expect(exp).toBeGreaterThan(now);
    expect(exp).toBeLessThan(now + 366 * 24 * 3600 * 1000);
    expect(t).toContain('Canonical: https://ebda.app/.well-known/security.txt');
  });
  it('llms.txt and og assets exist; legal pages show their version, the only long numbers being the register number and the office map link on the legal notice', () => {
    expect(pub('llms.txt')).toMatch(/^# Ebda/);
    expect(pub('og.png').length).toBeGreaterThan(1000);
    for (const [locale, word] of [
      ['ar', 'الإصدار'],
      ['en', 'Version'],
    ] as const) {
      for (const page of LEGAL_SLUGS) {
        const cur = currentLegalVersion(LEGAL_POLICIES, DOC_OF[page]);
        const html = renderToStaticMarkup(<LegalPage locale={locale} page={page} />);
        expect(html).toContain(`${word} ${cur.version}`);
        // the only long numbers: the WhatsApp button's wa.me href, and on the legal notice the commercial register number and the
        // exact office map link (its place id)
        const phone = html.replace(/201514191411/g, '');
        if (page === 'legal') expect(phone).toContain('322004');
        const withoutPhone =
          page === 'legal'
            ? phone.replaceAll(BRAND.office.mapUrl, '').replace(/\b322004\b/g, '')
            : phone;
        expect(withoutPhone).not.toMatch(/\b\d{5,}\b/);
      }
    }
  });
  it('every legal page (both locales) is versioned, names the contact, and has no placeholders', () => {
    for (const locale of ['ar', 'en'] as const)
      for (const page of LEGAL_SLUGS) {
        const html = renderToStaticMarkup(<LegalPage locale={locale} page={page} />);
        expect(html).toContain('ahlan@ebda.app');
        // a bracketed placeholder in the document; the page's JSON-LD (arrays) is not document text
        const text = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '');
        expect(text).not.toMatch(/\[[^\]]*\]/);
        expect(html.match(/<section/g)!.length).toBeGreaterThanOrEqual(5);
      }
  });
  it("each legal page's date and version equal LEGAL_POLICIES, in ar and en (Ruling LEGAL-4)", () => {
    for (const locale of ['ar', 'en'] as const)
      for (const page of LEGAL_SLUGS) {
        const cur = currentLegalVersion(LEGAL_POLICIES, DOC_OF[page]);
        const html = renderToStaticMarkup(<LegalPage locale={locale} page={page} />).toLowerCase();
        expect(html).toContain(
          `<time datetime="${cur.publishedAt}">${formatLegalDate(cur.publishedAt, locale).toLowerCase()}</time>`
        );
      }
  });
  it('the legal copy holds no date or version literal, and the registry titles/slugs match the pages', () => {
    for (const locale of ['ar', 'en'] as const) {
      const lp = COPY[locale].legalPages;
      expect(Object.keys(lp.updated).sort()).toEqual(['label', 'versionLabel']);
      expect(lp.notice).not.toMatch(/\d/);
      for (const page of LEGAL_SLUGS) {
        const key = DOC_OF[page];
        expect(LEGAL_DOC_TITLE[key][locale]).toBe(lp[key].title);
        expect(LEGAL_DOC_SLUG[key]).toBe(page);
      }
    }
  });
  it('footer.legalVersion states the newest legal update date from LEGAL_POLICIES, no version (A3, M5)', () => {
    // Independent of content.ts: every document's current publishedAt, sorted, newest last.
    const latest = (Object.keys(LEGAL_POLICIES) as LegalDocKey[])
      .map(k => currentLegalVersion(LEGAL_POLICIES, k).publishedAt)
      .sort()
      .at(-1)!;
    for (const locale of ['ar', 'en'] as const) {
      const t = COPY[locale].footer.legalVersion;
      expect(t).toContain(formatLegalDate(latest, locale));
      expect(t).not.toMatch(/version|الإصدار|\b\d+\.\d+\b/i);
      expect(t).not.toMatch(/[٠-٩]/);
    }
    const src = readFileSync(
      path.resolve(__dirname, '../../apps/marketing/src/lib/content.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/legalVersion:\s*['"`][^'"`]*\d/);
  });
  it('sitemap lists every legal page in both locales', async () => {
    const { default: sitemap } = await import('../../apps/marketing/src/app/sitemap');
    const urls = sitemap().map(e => e.url);
    for (const slug of LEGAL_SLUGS) {
      expect(urls).toContain(`https://ebda.app/${slug}/`);
      expect(urls).toContain(`https://ebda.app/en/${slug}/`);
    }
  });
  it('no inherited third-party branding in any rendered page or public file', () => {
    const F = 'For' + 'ce';
    const bad = new RegExp(
      `${F} AI|${F}AI|${F} Website Builder|${F}-ai|\\b${'FW' + 'B'}\\b|\\b${F}\\b`,
      'i'
    );
    const all = [ar, en, pub('llms.txt'), pub('.well-known/security.txt')];
    for (const p of LEGAL_SLUGS)
      for (const l of ['ar', 'en'] as const)
        all.push(renderToStaticMarkup(<LegalPage locale={l} page={p} />));
    for (const s of all) expect(s).not.toMatch(bad);
  });
});
