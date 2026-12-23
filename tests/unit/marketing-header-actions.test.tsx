// The Menu's actions (Ruling NAV-MENU-ACTIONS-1), the one primary action (Ruling MKT-1130-NAV-1, replaces NAV-CTA-1 and
// NAV-CTA-2) and the bar's ladder (Ruling NAV-BAR-FIT-1): the CTA and WhatsApp are ONE block, the last item of the Menu;
// the CTA is "Open your store" everywhere; the CSS that decides which items sit in the bar at each width is still there.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/font/google', () => {
  const font = () => ({ className: '', variable: '', style: {} });
  return { Geist: font, Geist_Mono: font, IBM_Plex_Sans_Arabic: font, IBM_Plex_Mono: font };
});

import type { PageSlug } from '../../apps/marketing/src/lib/site';

const LOCALES = ['ar', 'en'] as const;
type L = (typeof LOCALES)[number];
// Literals on purpose: the old CTA labels must not come back by pasting them into the shared data.
const OPEN = { ar: 'افتح متجرك', en: 'Open your store' } as const;
const CHOOSE = { ar: 'اختار منتجك', en: 'Choose a product' } as const;
const TALK = { ar: 'كلّمنا', en: 'Talk to us' } as const;

afterEach(() => vi.unstubAllEnvs());

async function render(l: L, page: PageSlug) {
  vi.resetModules();
  const { Header } = await import('../../apps/marketing/src/components/Header');
  return renderToStaticMarkup(<Header locale={l} page={page} />);
}

/** The Menu panel: the direct children of `details.nav-menu > ul`, as the HTML of each top-level `li`. */
function menuItems(html: string): string[] {
  // the Menu holds no nested <details>, so its first `</ul></details>` is its own end
  const menu = /<details class="nav-menu">.*?<\/summary><ul>(.*?)<\/ul><\/details>/s.exec(html);
  expect(menu, 'the Menu panel').not.toBeNull();
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (const m of menu![1].matchAll(/<(\/?)li\b[^>]*>/g)) {
    if (!m[1]) {
      if (depth === 0) start = m.index;
      depth++;
    } else if (--depth === 0) items.push(menu![1].slice(start, m.index + m[0].length));
  }
  return items;
}
const link = (html: string, cls: string) =>
  new RegExp(
    `<a\\b(?=[^>]*class="[^"]*\\b${cls}\\b[^"]*")[^>]*href="([^"]*)"[^>]*>(.*?)</a>`,
    's'
  ).exec(html) ??
  new RegExp(
    `<a\\b[^>]*href="([^"]*)"(?=[^>]*class="[^"]*\\b${cls}\\b[^"]*")[^>]*>(.*?)</a>`,
    's'
  ).exec(html);

describe('header: the Menu ends with one actions block', () => {
  for (const l of LOCALES) {
    {
      for (const page of ['', 'store', 'contact'] as PageSlug[]) {
        it(`${l} /${page}: language, then CTA + WhatsApp as the last item`, async () => {
          const items = menuItems(await render(l, page));
          const last = items.at(-1)!;
          expect(last).toMatch(/^<li class="menu-actions">/);
          expect(items.at(-2)).toMatch(/^<li class="menu-lang">/);
          // one CTA and one WhatsApp link, in that order, and nowhere else in the Menu
          expect(last.match(/<a\b/g)).toHaveLength(2);
          expect(last.indexOf('nav-cta')).toBeLessThan(last.indexOf('data-whatsapp'));
          expect(last).toMatch(/class="nav-cta menu-start"/);
          const rest = items.slice(0, -1).join('');
          expect(rest).not.toMatch(/nav-cta|data-whatsapp|menu-start/);
          expect(items.join('')).not.toMatch(/menu-wa\b/);
        });
      }
    }
  }
});

describe('header: ONE primary action, Open your store (Ruling MKT-1130-NAV-1)', () => {
  for (const l of LOCALES) {
    it(`${l}: every studio page has the one CTA in the bar and in the Menu, to the Store sign-up`, async () => {
      for (const page of ['', 'contact', 'store'] as PageSlug[]) {
        const html = await render(l, page);
        for (const cls of ['menu-start', 'header-start']) {
          const a = link(html, cls);
          expect(a, `${page} ${cls}`).not.toBeNull();
          expect(a![1], `${page} ${cls}`).toBe(
            `https://store.ebda.app/signup${l === 'en' ? '?lang=en' : ''}`
          );
          expect(a![2], `${page} ${cls}`).toBe(OPEN[l]);
        }
        expect(html).not.toContain(CHOOSE[l]);
        expect(html).not.toContain(`>${TALK[l]}<`);
        // the Store's product bar does not repeat it
        expect(link(html, 'product-cta')).toBeNull();
      }
    });
    it(`${l}: the bar carries no WhatsApp shortcut (it is in the Menu and the footer)`, async () => {
      const html = await render(l, '');
      const actions = /<div class="header-actions">(.*?)<\/div><\/div><\/header>/s.exec(html)![1];
      expect(actions).not.toMatch(/data-whatsapp|wa-compact/);
    });
    it(`${l}: the bar is a flat row, Store, Chat, Pricing, Help, then Log in (no mega-menu; Ruling MKT-1130-NAV-2)`, async () => {
      const html = await render(l, '');
      const bar = /<ul class="nav-links">(.*?)<\/ul><details class="nav-menu">/s.exec(html)![1];
      const names = [...bar.matchAll(/<li><a [^>]*>([^<]+)/g)].map(m => m[1]);
      expect(names).toEqual(
        l === 'ar'
          ? ['ابدأ ستور', 'ابدأ شات', 'الأسعار', 'المساعدة']
          : ['Ebda Store', 'Ebda Chat', 'Pricing', 'Help']
      );
      expect(bar).not.toMatch(/<details/);
      expect(bar).not.toMatch(/الخدمات|Services/);
    });
    it(`${l}: an Ebda Chat page keeps its own CTA (the product's), no studio button in the bar`, async () => {
      const html = await render(l, 'whatsapp');
      expect(link(html, 'header-start')).toBeNull();
      const menu = link(html, 'menu-start');
      const bar = link(html, 'product-cta');
      expect(menu).not.toBeNull();
      expect(bar).not.toBeNull();
      expect(menu![1]).toBe(bar![1]);
      expect(menu![2]).toBe(bar![2]);
      expect(menu![2]).not.toBe(OPEN[l]);
    });
  }
});

// The ladder itself is CSS and is proven in a browser (the sweep in Ruling NAV-BAR-FIT-1). This only keeps its rules
// from being deleted or loosened by an unrelated edit: each one was a measured overflow.
describe('header: the bar ladder is still in chrome.css (NAV-BAR-FIT-1)', () => {
  const css = readFileSync(
    resolve(__dirname, '../../apps/marketing/src/app/chrome.css'),
    'utf8'
  ).replace(/\s+/g, ' ');
  const block = (query: string) => {
    const at = css.indexOf(`@media ${query} {`);
    expect(at, query).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = css.indexOf('{', at); i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) return css.slice(at, i + 1);
    }
    throw new Error(`unclosed ${query}`);
  };
  it('the gold CTA never leaves the bar (brief v2.1 C2): no rule hides .header-start, the Menu has no second copy', () => {
    expect(css).not.toMatch(/\.header-actions \.header-start \{ display: none; \}/);
    expect(css).toMatch(/\.nav-menu \.menu-start \{ display: none; \}/);
  });
  it('up to 679px language and Log in leave the bar; the Menu hides them only from 680px, 44px tall', () => {
    expect(block('(max-width: 679px)')).toMatch(
      /\.header-actions \.lang-toggle, \.link-login, \.login-menu \{ display: none; \}/
    );
    expect(block('(min-width: 680px)')).toMatch(
      /\.nav-menu > ul > \.menu-login, \.nav-menu > ul > \.menu-lang \{ display: none; \}/
    );
    expect(css.match(/\.menu-lang[^{}]*\{[^}]*display: none/g)).toHaveLength(1);
    expect(css).toMatch(/\.nav-menu \.menu-lang a, \.nav-menu \.wa-link \{[^}]*min-height: 44px;/);
  });
  it('up to 440px the Menu has what the bar has no room for: search, and the CTA of an Ebda Chat page', () => {
    const b = block('(max-width: 440px)');
    expect(b).toMatch(/\.nav-menu > ul > \.menu-search \{ display: list-item; \}/);
    expect(b).toMatch(/\.nav-menu \.menu-own-cta > a\.nav-cta \{ display: flex;/);
  });
  it('from 1480px the English links keep the 1200px spacing', () => {
    expect(block('(min-width: 1480px)')).toMatch(
      /html\[lang='en'\] \.nav-links \{ gap: 18px; padding-inline-start: 8px; \}/
    );
  });
  it('nothing is pinned inside the Menu, so no link or focus ring can sit under it (SITES-MENU-1)', () => {
    const rules = [...css.matchAll(/([^{}]*(?:nav-menu|menu-)[^{}]*)\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(5);
    for (const [, sel, body] of rules) expect(body, sel).not.toMatch(/position: (sticky|fixed)/);
  });
});
