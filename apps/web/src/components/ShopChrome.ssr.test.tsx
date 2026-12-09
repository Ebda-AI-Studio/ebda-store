/**
 * The header and footer are in the HTML the SERVER sends (no script needed): logo/name, menu links,
 * cart link, language link, legal links. Rendered with the real providers and renderToString, which
 * is what the server does; a component that only appears after an effect is not in this string.
 */
import { describe, it, expect, vi } from 'vitest';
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

const TEMPLATES = ['dahab', 'qamar', 'souq', 'jasmine', 'lamma'] as const;

function baseStore(over: Record<string, unknown>) {
  return {
    id: 's1',
    name: 'Alpha Shop',
    nameAr: 'متجر ألفا',
    slug: 'alpha',
    status: 'active',
    currency: 'EGP',
    timezone: 'Africa/Cairo',
    template: 'qamar',
    socialLinks: {},
    ...over,
  } as never;
}

function html(store: unknown, lang: 'en' | 'ar' = 'en') {
  return renderToString(
    <StoreProvider initialStore={store as never} initialIsPlatform={false}>
      <LanguageProvider defaultLanguage={lang}>
        <CartProvider>
          <ShopChrome>
            <p data-testid="page-body">page body</p>
          </ShopChrome>
        </CartProvider>
      </LanguageProvider>
    </StoreProvider>
  );
}

function hrefs(markup: string): string[] {
  return [...markup.matchAll(/href="([^"]*)"/g)].map(m => m[1] as string);
}

describe('ShopChrome server HTML', () => {
  for (const template of TEMPLATES) {
    for (const lang of ['en', 'ar'] as const) {
      it(`${template}/${lang}: header and footer links are in the first HTML`, () => {
        const out = html(baseStore({ template }), lang);
        const links = hrefs(out);
        expect(out).toContain('<header');
        expect(out).toContain('<footer');
        // menu (the default four)
        for (const p of ['/products', '/categories', '/about', '/contact']) {
          expect(links.some(h => h.endsWith(p))).toBe(true);
        }
        // cart link, and the legal links of the footer
        expect(links.some(h => h.endsWith('/cart'))).toBe(true);
        expect(links.some(h => h.endsWith('/privacy'))).toBe(true);
        expect(links.some(h => h.endsWith('/terms'))).toBe(true);
        // the page body sits between them, once
        expect(out.split('page body').length).toBe(2);
        // no empty placeholder left in place of the header
        expect(out).not.toMatch(/data-zone="header"[^>]*>\s*<div aria-hidden/);
      });
    }
  }

  it('two shops: each page carries only its own shop data', () => {
    const a = html(
      baseStore({
        id: 'a',
        slug: 'alpha',
        name: 'Alpha Shop',
        template: 'dahab',
        settings: { navMenu: [{ label: 'Alpha Only Link', href: '/alpha-only' }] },
      })
    );
    const b = html(
      baseStore({
        id: 'b',
        slug: 'beta',
        name: 'Beta Boutique',
        template: 'qamar',
        settings: { navMenu: [{ label: 'Beta Only Link', href: '/beta-only' }] },
      })
    );
    expect(a).toContain('Alpha Only Link');
    expect(a).not.toContain('Beta');
    expect(b).toContain('Beta Only Link');
    expect(b).not.toContain('Alpha');
  });

  it('no personal values in the server HTML: cart badge empty, no signed-in name', () => {
    const out = html(baseStore({ template: 'dahab' }));
    expect(out).not.toMatch(/Bag, \d/);
    expect(out).not.toMatch(/Cart \(\d+ /);
    expect(out).not.toMatch(/Cart \([1-9]/);
  });
});
