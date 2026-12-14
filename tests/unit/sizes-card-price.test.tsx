// @vitest-environment jsdom
/**
 * A size without its own price (null) sells at the PRODUCT's price, so a shop card's "from" price counts it at that
 * price. Product 110 with only M at 130: S and L sell at 110, so the card says "from 110", not "130".
 * Covers the shared helper, the shared card and the carousel. All sizes following the product keeps the plain price
 * (and its sale price); switched-off sizes never reach the card (the listing sends active sizes only).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { render, screen, cleanup, act } from '@testing-library/react';
import { STORES } from '../fixtures/builder/homepage-data';

const ctx = vi.hoisted(() => ({
  lang: 'en' as 'en' | 'ar',
  store: {} as Record<string, unknown>,
  all: [] as Array<(e: unknown[]) => void>,
}));

vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: ctx.store, layout: null, isPlatform: false, isLoading: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => (ctx.store as { theme?: unknown }).theme,
  useStoreTemplate: () => (ctx.store as { template?: string }).template,
  useIsPlatform: () => false,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    useLanguage: () => ({
      language: ctx.lang,
      direction: ctx.lang === 'ar' ? 'rtl' : 'ltr',
      isRtl: ctx.lang === 'ar',
      setLanguage: () => {},
      t: (en: string, ar?: string) => (ctx.lang === 'ar' ? (ar ?? en) : en),
    }),
  };
});
vi.mock('../../apps/web/src/contexts/CartContext', () => ({
  useCart: () => ({ items: [], itemCount: 0, total: 0, addItem: vi.fn(async () => true) }),
}));
vi.mock('../../apps/web/src/contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => false }),
}));
vi.mock('../../apps/web/src/hooks/useTemplateComponents', () => ({
  useTemplateComponents: () => ({ isLoading: false }),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ slug: 'linen-abaya' }),
  usePathname: () => '/products/linen-abaya',
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) =>
    React.createElement('img', { src, alt }),
}));
vi.mock('@ebda/ui', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, useToast: () => ({ success: vi.fn(), error: vi.fn() }) };
});
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../apps/web/src/components', () => ({
  ShopChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SectionErrorBoundary: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../apps/web/src/components/MarketingPixels', () => ({
  trackViewContent: () => {},
  trackAddToCart: () => {},
}));
vi.mock('../../apps/web/src/components/PostHogProvider', () => ({ captureEvent: () => {} }));
vi.mock('../../apps/web/src/components/ProductModel3d', () => ({
  Model3dToggle: () => null,
  ProductModel3dPanel: () => null,
}));
vi.mock('../../apps/web/src/components/commerce/DeliveryChip', () => ({
  DeliveryChip: () => null,
}));
vi.mock('../../apps/web/src/templates/shared/ShareProductRow', () => ({
  ShareProductRow: () => null,
}));
vi.mock('@/lib/api', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    api: {
      beaconProductView: () => {},
      get: vi.fn(async () => ({ data: [] })),
      getProducts: vi.fn(async () => ({ data: [] })),
    },
  };
});

class IO {
  constructor(cb: (e: unknown[]) => void) {
    ctx.all.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

import { variantSellPrices, getProductPricing } from '../../apps/web/src/lib/product-pricing';

const NB = '\u00A0';
const base = {
  id: 'p1',
  name: 'Tee',
  nameAr: 'تيشيرت',
  slug: 'tee',
  price: 11000,
  images: [{ id: 'i1', url: 'https://example.test/a.jpg', alt: 'a' }],
  inStock: true,
};
const sizes = (...prices: Array<number | undefined>) => prices.map(price => ({ price }));

describe('variantSellPrices', () => {
  it('mixed: a size without a price counts at the product price', () => {
    expect(
      variantSellPrices([{ price: null }, { price: 13000 }, { price: undefined }], 11000)
    ).toEqual([11000, 13000, 11000]);
  });
  it('all follow the product: empty, so the caller keeps the product price', () => {
    expect(variantSellPrices([{ price: null }, {}], 11000)).toEqual([]);
    expect(variantSellPrices(undefined, 11000)).toEqual([]);
  });
  it('all have their own price: unchanged', () => {
    expect(variantSellPrices([{ price: 9000 }, { price: 13000 }], 11000)).toEqual([9000, 13000]);
  });
});

describe('getProductPricing on a card', () => {
  it('mixed, lowest is the product price: "from" 110, not 130', () => {
    const r = getProductPricing({ price: 11000, variants: sizes(undefined, 13000, undefined) });
    expect(r).toMatchObject({
      mode: 'fromMin',
      displayPrice: 11000,
      minVariantPrice: 11000,
      maxVariantPrice: 13000,
    });
  });
  it('mixed, own price is lower: "from" the own price', () => {
    const r = getProductPricing({ price: 11000, variants: sizes(undefined, 9000) });
    expect(r).toMatchObject({ mode: 'fromMin', displayPrice: 9000, maxVariantPrice: 11000 });
  });
  it('all follow: today\'s result, single price with its sale price, no "from"', () => {
    const r = getProductPricing({
      price: 11000,
      compareAtPrice: 15000,
      variants: sizes(undefined, undefined),
    });
    expect(r).toMatchObject({
      mode: 'single',
      displayPrice: 11000,
      displayCompare: 15000,
      minVariantPrice: null,
    });
  });
  it('all own prices: unchanged', () => {
    expect(getProductPricing({ price: 11000, variants: sizes(9000, 13000) })).toMatchObject({
      mode: 'fromMin',
      displayPrice: 9000,
    });
    expect(getProductPricing({ price: 11000, variants: sizes(9000, 9000) })).toMatchObject({
      mode: 'single',
      displayPrice: 9000,
    });
  });
  it('a switched-off size is not sent to the card, so it does not count', () => {
    // the listing sends active sizes only: S (off, follows) is gone; M 130 alone is the only size left
    expect(getProductPricing({ price: 11000, variants: sizes(13000) })).toMatchObject({
      mode: 'single',
      displayPrice: 13000,
    });
  });
});

const CASES: Array<[string, Array<number | undefined>, string, boolean]> = [
  ['mixed, lowest is the product price', [undefined, 13000, undefined], `110`, true],
  ['mixed, own price is lower', [undefined, 9000], `90`, true],
  ['all follow', [undefined, undefined], `110`, false],
];

describe('shop cards show the price the sizes sell at', () => {
  const draw = async (which: 'card' | 'carousel', variants: Array<number | undefined>) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    ctx.lang = 'en';
    ctx.store = { ...STORES.A, template: 'qamar', currency: 'EGP', theme: {} };
    const product = { ...base, variants: sizes(...variants) };
    if (which === 'card') {
      const { StorefrontProductCard } =
        await import('../../apps/web/src/templates/shared/StorefrontProductCard');
      const C = StorefrontProductCard as unknown as React.ComponentType<Record<string, unknown>>;
      return render(<C product={product} isRtl={false} currency="EGP" />).container;
    }
    const { ProductCarousel } = await import('../../apps/web/src/templates/shared/ProductCarousel');
    return render(
      <ProductCarousel products={[product] as never} title="T" isRtl={false} currency="EGP" />
    ).container;
  };
  for (const which of ['card', 'carousel'] as const)
    for (const [label, variants, price, from] of CASES)
      it(`${which}: ${label}`, async () => {
        const text = (await draw(which, variants)).textContent ?? '';
        expect(text).toContain(`EGP${NB}${price}`);
        expect(text).not.toContain(`EGP${NB}130`);
        if (from) expect(text).toMatch(/From/i);
        else expect(text).not.toMatch(/From/i);
      });
});
