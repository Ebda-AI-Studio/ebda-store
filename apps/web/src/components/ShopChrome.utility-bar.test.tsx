/**
 * Register row 4025 (TOP-BAR-4025-1222): the shop draws the top utility bar the merchant edits, in every template and both
 * languages, ONLY when it has content. "Nothing drawn" is proven as the server HTML being identical to a store with no bar.
 */
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/products',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

const { StoreProvider } = await import('../contexts/StoreContext');
const { LanguageProvider } = await import('../contexts/LanguageContext');
const { CartProvider } = await import('../contexts/CartContext');
const { ShopChrome } = await import('./ShopChrome');
const { ToastProvider } = await import('@ebda/ui');

const TEMPLATES = ['dahab', 'qamar', 'souq', 'jasmine', 'lamma'] as const;

const link = (over: Record<string, unknown> = {}) => ({
  label: 'Ask us',
  labelAr: 'اسألنا',
  href: '/ask-us',
  enabled: true,
  ...over,
});

function html(template: string, lang: 'en' | 'ar', utilityBar?: unknown, over: object = {}) {
  const store = {
    id: 's1',
    name: 'Alpha Shop',
    nameAr: 'متجر ألفا',
    slug: 'alpha',
    status: 'active',
    currency: 'EGP',
    timezone: 'Africa/Cairo',
    template,
    socialLinks: {},
    settings: utilityBar === undefined ? {} : { utilityBar },
    ...over,
  };
  return renderToString(
    <StoreProvider initialStore={store as never} initialIsPlatform={false}>
      <LanguageProvider defaultLanguage={lang}>
        <ToastProvider>
          <CartProvider>
            <ShopChrome>
              <p>page body</p>
            </ShopChrome>
          </CartProvider>
        </ToastProvider>
      </LanguageProvider>
    </StoreProvider>
  );
}

const bar = (markup: string) =>
  new DOMParser().parseFromString(markup, 'text/html').querySelector('[data-utility-bar]');

const EMPTY: Array<[string, unknown]> = [
  ['an empty object', {}],
  ['switched off', { enabled: false, links: [link()] }],
  ['no links', { enabled: true, links: [] }],
  ['every link off', { enabled: true, links: [link({ enabled: false })] }],
  ['a blank label', { enabled: true, links: [link({ label: '  ', labelAr: '' })] }],
  ['a blank path', { enabled: true, links: [link({ href: '  ' })] }],
  ['an unsafe path', { enabled: true, links: [link({ href: 'javascript:alert(1)' })] }],
];

describe('the top utility bar', () => {
  for (const template of TEMPLATES) {
    for (const lang of ['en', 'ar'] as const) {
      it(`${template}/${lang}: a filled bar is in the server HTML, above the one header`, () => {
        const out = html(template, lang, {
          enabled: true,
          links: [link(), link({ label: 'Hidden one', href: '/hidden', enabled: false })],
        });
        const drawn = bar(out);
        const links = [...(drawn?.querySelectorAll('a') ?? [])];
        expect(links.map(a => [a.getAttribute('href'), a.textContent])).toEqual([
          ['/ask-us', lang === 'ar' ? 'اسألنا' : 'Ask us'],
        ]);
        expect(links[0]?.className.split(' ')).toContain('min-h-11');
        expect(drawn?.getAttribute('aria-label')).toBeTruthy();
        expect(out.indexOf('data-utility-bar')).toBeLessThan(out.indexOf('<header'));
        expect(out.split('<header').length).toBe(2);
      });

      it(`${template}/${lang}: an empty bar draws nothing at all`, () => {
        const none = html(template, lang);
        expect(bar(none)).toBeNull();
        for (const [name, value] of EMPTY) expect(html(template, lang, value), name).toBe(none);
      });
    }
  }

  it('drops a Locations link while the store has Locations off', () => {
    const value = { enabled: true, links: [link({ href: '/locations' })] };
    expect(bar(html('qamar', 'en', value, { locationsEnabled: false }))).toBeNull();
    expect(bar(html('qamar', 'en', value, { locationsEnabled: true }))).not.toBeNull();
  });

  it("drops a link to the store's About page while that page is hidden, as the menu does", () => {
    const value = { enabled: true, links: [link({ href: '/about' })] };
    expect(bar(html('qamar', 'en', value, { disabledCmsSlugs: ['about'] }))).toBeNull();
    expect(bar(html('qamar', 'en', value, { disabledCmsSlugs: [] }))).not.toBeNull();
  });

  it('shows a link that is named in Arabic only, on both pages', () => {
    const value = { enabled: true, links: [link({ label: '' })] };
    for (const lang of ['en', 'ar'] as const)
      expect(bar(html('qamar', lang, value))?.querySelector('a')?.textContent).toBe('اسألنا');
  });
});
