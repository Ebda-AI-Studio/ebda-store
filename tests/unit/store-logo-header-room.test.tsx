/**
 * A wide wordmark must never cover or push out the menu and the icons, in any registered header,
 * at any logo size, in both languages. The header gives the logo only the room it has: the logo
 * sits in a grid track that the menu and the icons cannot be squeezed out of, and the picture is
 * never wider than that track. A shop whose logo fits keeps the same place for every element.
 *
 * jsdom has no layout, so this pins the rules that do the limiting (markup + stylesheet); the
 * pictures in the PR show the result in a real browser.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';

const ctx = vi.hoisted(() => ({
  store: { id: 's', name: 'Atelier', template: 'qamar', look: null, theme: {} } as Record<
    string,
    unknown
  >,
  language: 'en' as 'en' | 'ar',
}));

vi.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt, className, style }: Record<string, never>) => (
    <img src={src} alt={alt} className={className} style={style} />
  ),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: ctx.store, isPlatform: false, isLoading: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => ({}),
  useStoreTemplate: () => ctx.store.template,
  useIsPlatform: () => false,
  useStoreBranding: () => ({ name: ctx.store.name }),
  useStoreContact: () => ({}),
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    useLanguage: () => ({
      language: ctx.language,
      direction: ctx.language === 'ar' ? 'rtl' : 'ltr',
      isRtl: ctx.language === 'ar',
      setLanguage: () => {},
      t: (en: string, ar: string) => (ctx.language === 'ar' ? ar : en),
    }),
  };
});
vi.mock('../../apps/web/src/contexts/CartContext', () => ({
  useCart: () => ({ items: [], bundles: [], itemCount: 0, total: 0 }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const { default: MinimalHeader } = await import('../../apps/web/src/templates/base/Header');
const { default: DahabHeader } = await import('../../apps/web/src/templates/dahab/Header');

const nav = ['Shop', 'About', 'Contact', 'Journal'].map(label => ({
  href: `/${label}`,
  label,
  labelAr: label,
}));
const branding = { name: 'Atelier', nameAr: 'أتيليه', logo: '/logo.png' };

type Variant = { name: string; render: () => string };
const variants: Variant[] = [
  {
    name: 'base (start)',
    render: () => renderToStaticMarkup(<MinimalHeader branding={branding} navigation={nav} />),
  },
  {
    name: 'base (qamar placement start)',
    render: () =>
      renderToStaticMarkup(
        <MinimalHeader branding={branding} navigation={nav} logoPlacement="start" />
      ),
  },
  {
    name: 'base (centre)',
    render: () =>
      renderToStaticMarkup(
        <MinimalHeader branding={branding} navigation={nav} logoPlacement="centre" />
      ),
  },
  {
    name: 'base (prominent search)',
    render: () =>
      renderToStaticMarkup(
        <MinimalHeader branding={branding} navigation={nav} searchPlacement="prominent" />
      ),
  },
  {
    name: 'dahab',
    render: () => renderToStaticMarkup(<DahabHeader branding={branding} navigation={nav} />),
  },
];

const css = fs.readFileSync(
  path.join(__dirname, '..', '..', 'apps/web/src/styles/globals.css'),
  'utf8'
);

describe('a store logo never takes more room than its header has', () => {
  it('the picture is capped by its own box in the stylesheet (phone and desktop)', () => {
    const rule = css.slice(css.indexOf('.store-logo {'));
    expect(rule).toMatch(/max-width:\s*min\(var\(--logo-mw, 150px\), 100%\)/);
    expect(rule).toMatch(/max-width:\s*min\(var\(--logo-mw-d, 210px\), 100%\)/);
  });

  for (const lang of ['en', 'ar'] as const) {
    for (const size of ['auto', 'sm', 'md', 'lg']) {
      for (const v of variants) {
        it(`${v.name}: ${lang}, logo size ${size}`, () => {
          ctx.language = lang;
          ctx.store = { ...ctx.store, theme: { logoSize: size } };
          const html = v.render();
          // the logo is there, and it is limited to its track
          expect(html).toContain('class="store-logo');
          if (v.name === 'dahab') {
            expect(html).toContain(
              'grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)]'
            );
            expect(html).toContain('min-w-0 max-w-full');
          } else if (v.name === 'base (centre)') {
            expect(html).toContain(
              'grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)]'
            );
            expect(html).toContain('min-w-0');
          } else if (v.name !== 'base (prominent search)') {
            // the menu is a grid track of its own beside the logo, not laid over it
            expect(html).toContain('lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]');
            expect(html).not.toContain('absolute left-1/2 -translate-x-1/2"');
            expect(html).toContain('lg:max-w-full');
            expect(html).toContain('md:max-w-[calc(100%-13rem)]');
          } else {
            // the search field takes the middle track; the logo is already capped at 16rem
            expect(html).toContain('md:max-w-[16rem]');
          }
        });
      }
    }
  }

  it('without a logo the markup keeps the old shape (nothing moves for a text wordmark)', () => {
    ctx.language = 'en';
    const html = renderToStaticMarkup(
      <MinimalHeader branding={{ ...branding, logo: null as never }} navigation={nav} />
    );
    expect(html).toContain('absolute left-1/2 -translate-x-1/2');
    expect(html).not.toContain('lg:grid-cols-');
  });
});
