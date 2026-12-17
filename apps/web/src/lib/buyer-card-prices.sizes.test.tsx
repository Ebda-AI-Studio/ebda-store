// @vitest-environment jsdom
/**
 * FOUND 2026-12-17: a product with options showed the RETAIL price on every list card while its product page showed the wholesale one.
 * The cards skipped any product with sizes. Now the card asks for its cheapest size in the SAME batched request, and every card render
 * path (5 skin cards, the shared card and carousel under the packs, the PLP row) shows the buyer's own "From" price.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

const auth = vi.hoisted(() => ({
  isAuthenticated: true,
  user: { id: 'buyer-A' } as { id: string } | null,
}));
const state = vi.hoisted(() => ({ lang: 'en' as 'en' | 'ar' }));
const resolvePrices = vi.hoisted(() => vi.fn());

window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<object>()),
  api: { resolvePrices },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ ...auth }),
  useOptionalAuth: () => ({ ...auth }),
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({
    store: { id: 's1', name: 'S', slug: 's', currency: 'EGP', theme: {} },
    layout: undefined,
  }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'qamar',
}));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: state.lang,
    isRtl: state.lang === 'ar',
    t: (en: string, ar?: string) => (state.lang === 'ar' ? (ar ?? en) : en),
    setLanguage: () => {},
  }),
  translations: {} as Record<string, string>,
}));
vi.mock('../contexts/CartContext', () => ({
  useCart: () => ({ items: [], bundles: [], addItem: vi.fn() }),
}));
vi.mock('../contexts/WishlistContext', () => ({
  useWishlist: () => ({ isInWishlist: () => false, toggleItem: vi.fn(), items: [] }),
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) =>
    React.createElement('img', { src, alt }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, prefetch: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: React.PropsWithChildren<{ href: string }>) =>
    React.createElement('a', { href, ...rest }, children),
}));

import { clearBuyerCardPrices, useBuyerCardPrice } from './buyer-card-prices';
import { toTemplateProduct } from '../templates/adapters';
import BaseCard from '../templates/base/ProductCard';
import DahabCard from '../templates/dahab/ProductCard';
import { StorefrontProductCard } from '../templates/shared/StorefrontProductCard';
import { ProductCarousel } from '../templates/shared/ProductCarousel';
import { ProductListItem } from '../app/products/ProductListItem';
import { ProductSpotlightSection } from '../builder/sections/ProductSpotlightSection';
import { ShopTheLookSection } from '../builder/sections/ShopTheLookSection';
import { StepsSection } from '../builder/sections/StepsSection';
import type { Product } from './api';

type BlockNode = React.ComponentProps<typeof StepsSection>['blocks'][number];

const S = 'size-small';
const L = 'size-large';
const product = {
  id: 'p-sizes',
  name: 'Ring with sizes',
  slug: 'ring-with-sizes',
  price: 485_000,
  compareAtPrice: null,
  images: [],
  inventory: 5,
  inStock: true,
  status: 'active',
  variants: [
    { id: L, title: 'L', price: 520_000, inventory: 5 },
    { id: S, title: 'S', price: 485_000, inventory: 5 },
  ],
} as unknown as Product;

/** The endpoint's behaviour for a 10% group: it answers the exact lines it is asked for. */
const tenPercentOff = async (
  items: Array<{ productId: string; variantId?: string; qty: number }>
) => ({
  success: true,
  data: {
    prices: items.map(i => {
      const listPrice = i.variantId === L ? 520_000 : 485_000;
      return {
        productId: i.productId,
        variantId: i.variantId ?? null,
        qty: i.qty,
        unitPrice: listPrice * 0.9,
        listPrice,
        priceSource: 'group',
      };
    }),
  },
});

beforeEach(() => {
  vi.useFakeTimers();
  resolvePrices.mockReset().mockImplementation(tenPercentOff);
  auth.isAuthenticated = true;
  auth.user = { id: 'buyer-A' };
  state.lang = 'en';
  clearBuyerCardPrices();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });

const tp = toTemplateProduct(product);
const withPhoto = { ...product, images: [{ id: 'i1', url: '/ring.jpg' }] } as unknown as Product;
const block = (type: string, settings: object) =>
  ({ id: `${type}-1`, type, settings }) as unknown as BlockNode;
const surfaces: Array<[string, () => React.ReactElement]> = [
  [
    'spotlight list row',
    () => <ProductSpotlightSection settings={{}} products={[toTemplateProduct(withPhoto)]} />,
  ],
  [
    'spotlight stage',
    () => (
      <ProductSpotlightSection
        settings={{ layout: 'stage' }}
        products={[toTemplateProduct(withPhoto)]}
      />
    ),
  ],
  [
    'look row',
    () => (
      <ShopTheLookSection
        settings={{}}
        blocks={[block('look', { title: 'Look', productIds: ['p-sizes'] })]}
        products={[withPhoto]}
      />
    ),
  ],
  [
    'routine row',
    () => (
      <StepsSection
        settings={{}}
        blocks={[1, 2, 3].map(i => ({
          ...block('step', { title: `Step ${i}`, productIds: ['p-sizes'] }),
          id: `step-${i}`,
        }))}
        products={[withPhoto]}
      />
    ),
  ],
  ['base card', () => <BaseCard product={tp} />],
  ['dahab card', () => <DahabCard product={tp} />],
  ['shared card', () => <StorefrontProductCard product={tp} />],
  ['carousel', () => <ProductCarousel title="T" products={[tp]} />],
  [
    'list row',
    () => (
      <ProductListItem
        product={product}
        isInCompare={false}
        onToggleCompare={() => {}}
        onAddToCart={() => {}}
      />
    ),
  ],
];

describe('a product with sizes shows the signed-in buyer their own "from" price', () => {
  it.each(surfaces)('%s: From 4,365, retail 4,850 struck through', async (_name, el) => {
    const { container } = render(el());
    expect(container.textContent).not.toContain('4,365'); // the first paint (and the cached page) is retail
    await flush();
    expect(container.textContent).toMatch(/From\s*EGP\s*4,365/);
    expect(container.textContent).toContain('4,850');
    expect(container.textContent).toContain('Your wholesale price');
  });

  it('in Arabic too', async () => {
    state.lang = 'ar';
    const { container } = render(<StorefrontProductCard product={tp} />);
    await flush();
    expect(container.textContent).toMatch(/من\s*4,365/);
    expect(container.textContent).toContain('سعر الجملة بتاعك');
  });

  it.each(surfaces)('%s: a signed-out visitor sees retail and sends nothing', async (_name, el) => {
    auth.isAuthenticated = false;
    auth.user = null;
    const { container } = render(el());
    await flush();
    expect(resolvePrices).not.toHaveBeenCalled();
    expect(container.textContent).toContain('4,850');
    expect(container.textContent).not.toContain('4,365');
  });
});

describe('the number of requests does not grow', () => {
  const page = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...tp,
      id: `p${i}`,
      // half the page has sizes: one line per product, never one per size
      variants: i % 2 ? tp.variants : undefined,
    }));
  it('a 24-card page = ONE request with one line per product, asking for the cheapest size', async () => {
    render(
      <>
        {page(24).map(p => (
          <StorefrontProductCard key={p.id} product={p} />
        ))}
      </>
    );
    await flush();
    expect(resolvePrices).toHaveBeenCalledTimes(1);
    const items = resolvePrices.mock.calls[0][0];
    expect(items).toHaveLength(24);
    expect(items[0]).toEqual({ productId: 'p0', qty: 1 });
    expect(items[1]).toEqual({ productId: 'p1', variantId: S, qty: 1 });
  });
});

describe('which line stands for the product', () => {
  it('the size the shopper picked (a look piece) is the one asked for and shown', async () => {
    function Piece() {
      const price = useBuyerCardPrice(tp, { id: L, price: 520_000 });
      return <span>{price ?? 'retail'}</span>;
    }
    const { container } = render(<Piece />);
    await flush();
    expect(resolvePrices.mock.calls[0][0]).toEqual([
      { productId: 'p-sizes', variantId: L, qty: 1 },
    ]);
    expect(container.textContent).toBe('468000');
  });
  it('a size with no price of its own sells at the product price; when that is the cheapest, the product is asked', async () => {
    const p = {
      ...tp,
      price: 400_000,
      variants: [{ id: S }, { id: L, price: 520_000 }],
    };
    render(<StorefrontProductCard product={p} />);
    await flush();
    expect(resolvePrices.mock.calls[0][0]).toEqual([{ productId: 'p-sizes', qty: 1 }]);
  });
});
