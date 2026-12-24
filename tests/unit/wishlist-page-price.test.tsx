// @vitest-environment jsdom
/**
 * WISHLIST-UNIT-1222: a 250 EGP scarf read 2.50 on the wishlist page. The server's own card shape goes in, the page a shopper
 * sees comes out, with the shop's real price formatter in between: a unit mix-up on either side fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { wishlistCardProduct } from '@api/lib/wishlist-card';

const ctx = vi.hoisted(() => ({
  lang: 'en' as 'en' | 'ar',
  items: [] as unknown[],
  addToCart: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  tracked: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));

vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's1', currency: 'EGP', theme: {} }, layout: null }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'qamar',
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLanguage: () => ({
    language: ctx.lang,
    isRtl: ctx.lang === 'ar',
    t: (en: string, ar: string) => (ctx.lang === 'ar' ? ar : en),
  }),
}));
vi.mock('../../apps/web/src/contexts/CartContext', () => ({
  useCart: () => ({ items: [], bundles: [], addItem: vi.fn() }),
}));
vi.mock('../../apps/web/src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' }, isLoading: false }),
  useOptionalAuth: () => null,
}));
vi.mock('../../apps/web/src/components', () => ({
  ShopChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  MinimalChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/web/src/hooks/useCurrentUrl', () => ({ useCurrentUrl: () => '' }));
vi.mock('../../apps/web/src/hooks/useTemplateComponents', async () => {
  const { StorefrontProductCard } =
    await import('../../apps/web/src/templates/shared/StorefrontProductCard');
  type CardProps = React.ComponentProps<typeof StorefrontProductCard>;
  const ProductGrid = (p: {
    products: CardProps['product'][];
    onAddToCart: CardProps['onAddToCart'];
  }) => (
    <>
      {p.products.map(x => (
        <StorefrontProductCard
          key={x.id}
          product={x}
          currency="EGP"
          pack="qamar"
          onAddToCart={p.onAddToCart}
        />
      ))}
    </>
  );
  return { useTemplateComponents: () => ({ isLoading: false, components: { ProductGrid } }) };
});
vi.mock('../../apps/web/src/lib/track-cart-add', () => ({
  trackConfirmedAdd: (p: unknown) => ctx.tracked(p),
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) => <img src={src} alt={alt} />,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, prefetch: () => {}, replace: () => {} }),
  usePathname: () => '/wishlist',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    prefetch: _p,
    ...rest
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('../../apps/web/src/lib/api', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hasSessionHint: () => true,
  api: {
    get: async () => ({ success: true, data: { items: ctx.items, isPublic: true } }),
    addToCart: (...a: unknown[]) => ctx.addToCart(...a),
  },
}));

import WishlistClient from '../../apps/web/src/app/wishlist/WishlistClient';
import SharedWishlistClient from '../../apps/web/src/app/wishlist/shared/[userId]/SharedWishlistClient';

/** A scarf as the database holds it: 250 pounds, was 300. */
const scarf = wishlistCardProduct({
  id: 'p1',
  name: 'Scarf',
  nameAr: 'طرحة',
  slug: 'scarf',
  price: 25_000,
  compareAtPrice: 30_000,
  status: 'active',
  inventory: 5,
  allowBackorder: false,
  lowStockThreshold: 1,
  images: [],
  variants: [],
});

beforeEach(() => {
  ctx.lang = 'en';
  ctx.items = [{ id: 'w1', product: JSON.parse(JSON.stringify(scarf)) }];
  ctx.addToCart = vi.fn(async () => ({ success: true }));
  ctx.tracked = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => ({ success: true, data: { items: ctx.items } }) }))
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The page's text with every kind of space as one plain space and the direction marks gone. */
const text = () =>
  (document.body.textContent ?? '').replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s/g, ' ');

const pages: Array<[string, () => React.ReactElement]> = [
  ['the wishlist page', () => <WishlistClient />],
  ['the shared wishlist page', () => <SharedWishlistClient userId="u1" />],
];

describe.each(pages)('%s', (_name, page) => {
  it.each(['en', 'ar'] as const)('shows 250 for a 250 EGP product, was 300 (%s)', async lang => {
    ctx.lang = lang;
    await act(async () => {
      render(page());
    });
    expect(text()).toMatch(lang === 'ar' ? /250 ج\.م/ : /EGP 250/);
    expect(text()).toContain('300');
    expect(text()).not.toContain('2.50');
    expect(text()).not.toContain('3.00');
  });

  it('reports the add to the pixels in piastres', async () => {
    await act(async () => {
      render(page());
    });
    await act(async () => {
      screen.getByRole('button', { name: /add.*cart/i }).click();
    });
    expect(ctx.tracked).toHaveBeenCalledWith(expect.objectContaining({ priceMinor: 25_000 }));
  });
});
