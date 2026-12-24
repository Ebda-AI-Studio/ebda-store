// @vitest-environment jsdom
/**
 * Register row 3901: the header's search icon opens a field with the script. Before the script it
 * did nothing; it must be a plain link to the search page until then, with the same look.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

const ctx = vi.hoisted(() => ({ language: 'ar' as 'en' | 'ar' }));

vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's', name: 'Shop', theme: {} }, isPlatform: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => ({}),
  useStoreTemplate: () => 'qamar',
  useIsPlatform: () => false,
  useStoreBranding: () => ({ name: 'Shop' }),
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
vi.mock('../../apps/web/src/components/SearchAutocomplete', () => ({
  SearchAutocomplete: () => null,
}));
vi.mock('../../apps/web/src/hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (v: unknown) => String(v) }),
}));
vi.mock('../../apps/web/src/templates/dahab/Drawer', () => ({ DahabDrawer: () => null }));
vi.mock('../../apps/web/src/templates/dahab/CartDrawer', () => ({ DahabCartDrawer: () => null }));

const { default: MinimalHeader } = await import('../../apps/web/src/templates/base/Header');
const { default: DahabHeader } = await import('../../apps/web/src/templates/dahab/Header');

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const skins = [
  ['the base header', MinimalHeader],
  ['the Dahab header', DahabHeader],
] as const;

describe.each(skins)('the search icon of %s', (_skin, Header) => {
  it.each(['ar', 'en'] as const)('is a link before the script and a toggle after (%s)', async l => {
    ctx.language = l;
    const header = (
      <Header branding={{ name: 'Shop', nameAr: 'محل', logo: null }} urlPrefix="/store/shop" />
    );
    const label = `[aria-label="${l === 'ar' ? 'بحث' : 'Search'}"]`;
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = renderToString(header);
    const link = host.querySelector(`a${label}`)!;
    expect(link.getAttribute('href')).toBe('/store/shop/search');
    const look = link.getAttribute('class');

    await act(async () => {
      root = hydrateRoot(host, header);
    });

    const button = host.querySelector(`button${label}`)!;
    expect(button.getAttribute('class')).toBe(look);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector(`a${label}`)).toBeNull();
  });
});
