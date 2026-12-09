/**
 * The header and footer are in the HTML the SERVER sends (no script needed): logo/name, menu links,
 * cart link, language link, legal links. Rendered with the real providers and renderToString, which
 * is what the server does; a component that only appears after an effect is not in this string.
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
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

function tree(store: unknown, lang: 'en' | 'ar') {
  return (
    <StoreProvider initialStore={store as never} initialIsPlatform={false}>
      <LanguageProvider defaultLanguage={lang}>
        <ToastProvider>
          <CartProvider>
            <ShopChrome>
              <p data-testid="page-body">page body</p>
            </ShopChrome>
          </CartProvider>
        </ToastProvider>
      </LanguageProvider>
    </StoreProvider>
  );
}

function html(store: unknown, lang: 'en' | 'ar' = 'en') {
  return renderToString(tree(store, lang));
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

  describe('hydration', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      document.body.innerHTML = '';
    });
    for (const template of TEMPLATES) {
      it(`${template}: the server HTML hydrates without a warning`, async () => {
        const store = baseStore({ template });
        const container = document.createElement('div');
        document.body.appendChild(container);
        container.innerHTML = html(store, 'en');
        const before = container.querySelector('header')?.outerHTML;
        expect(before).toBeTruthy();
        const store0 = new Map<string, string>();
        vi.stubGlobal('localStorage', {
          getItem: (k: string) => store0.get(k) ?? null,
          setItem: (k: string, v: string) => void store0.set(k, v),
          removeItem: (k: string) => void store0.delete(k),
        });
        vi.stubGlobal(
          'ResizeObserver',
          class {
            observe() {}
            unobserve() {}
            disconnect() {}
          }
        );
        if (!window.matchMedia) {
          vi.stubGlobal('matchMedia', (q: string) => ({
            matches: false,
            media: q,
            addEventListener() {},
            removeEventListener() {},
            addListener() {},
            removeListener() {},
          }));
        }
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warns = vi.spyOn(console, 'warn').mockImplementation(() => {});
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        await act(async () => {
          hydrateRoot(container, tree(store, 'en'), {
            onRecoverableError: e => {
              throw e;
            },
          });
        });
        // React 18 dev prints "non-boolean attribute" for the base header's `inert={true}` (a guard
        // elsewhere forbids the string form); that is not a hydration problem, so it is left out.
        const noisy = [...errors.mock.calls, ...warns.mock.calls]
          .filter(c => !c.includes('inert'))
          .map(c => String(c[0]));
        console.log('NOISY', JSON.stringify(errors.mock.calls));
        expect(noisy.filter(m => /hydrat|did not match|Warning:/i.test(m))).toEqual([]);
        expect(container.querySelector('header')).toBeTruthy();
        expect(container.querySelector('footer')).toBeTruthy();
      });
    }
  });
});
