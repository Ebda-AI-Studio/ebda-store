// @vitest-environment jsdom
/**
 * Register row 3901: the server sends the souq search box before the page's script. A word typed
 * then must still be in the box when the script starts, and must be what gets searched.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { fireEvent } from '@testing-library/react';

const ctx = vi.hoisted(() => ({ language: 'ar' as 'en' | 'ar' }));

vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's', name: 'Souq', theme: {} }, isPlatform: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => ({}),
  useStoreTemplate: () => 'souq',
  useIsPlatform: () => false,
  useStoreBranding: () => ({ name: 'Souq' }),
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

const { default: MinimalHeader } = await import('../../apps/web/src/templates/base/Header');

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

// '' = the shop on its own address or a merchant's domain; a prefix = the shop opened under our own.
const addresses = [
  ['a custom domain', ''],
  ['our own address', '/store/souq'],
] as const;

describe.each(['ar', 'en'] as const)('a word typed before the script loads (%s)', lang => {
  it.each(addresses)('is kept and searched on %s', async (_where, urlPrefix) => {
    ctx.language = lang;
    const word = lang === 'ar' ? 'شاي' : 'tea';
    const onSearch = vi.fn();
    const header = (
      <MinimalHeader
        branding={{ name: 'Souq', nameAr: 'سوق', logo: null }}
        navigation={[]}
        urlPrefix={urlPrefix}
        searchPlacement="prominent"
        onSearch={onSearch}
      />
    );
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = renderToString(header);
    const form = host.querySelector<HTMLFormElement>('[data-zone="souq-search"]')!;
    const input = form.querySelector('input')!;

    // Without the script this is a plain search: the word goes to the results page.
    expect(form.getAttribute('method')).toBe('get');
    expect(form.getAttribute('action')).toBe(`${urlPrefix}/search`);
    expect(input.name).toBe('q');

    input.value = word;
    await act(async () => {
      root = hydrateRoot(host, header);
    });

    expect(input.value).toBe(word);
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(onSearch).toHaveBeenCalledWith(word);
  });
});
