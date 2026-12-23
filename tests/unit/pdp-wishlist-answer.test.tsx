// @vitest-environment jsdom
/**
 * The product page's heart says "added" / "removed" only when the server did it. The API client never throws on a refused
 * or unsent request: it resolves `{ success: false }`, so the answer itself has to be read.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import { STORES } from '../fixtures/builder/homepage-data';
import { api } from '../../apps/web/src/lib/api';

const ctx = vi.hoisted(() => ({
  store: null as unknown as Record<string, unknown>,
  answer: { success: true } as { success: boolean; error?: { code: string; message: string } },
  toastSuccess: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  toastError: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  replaceToast: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));

vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: ctx.store, layout: null, isPlatform: false, isLoading: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => ctx.store.theme,
  useStoreTemplate: () => ctx.store.template,
  useIsPlatform: () => false,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    useLanguage: () => ({
      language: 'en',
      direction: 'ltr',
      isRtl: false,
      setLanguage: () => {},
      t: (en: string) => en,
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
vi.mock('../../apps/web/src/hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (v: string | number) => String(v), numerals: 'latn' }),
  useStoreNumerals: () => 'latn',
}));
vi.mock('../../apps/web/src/hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `EGP ${n / 100}`,
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ slug: 'linen-abaya' }),
  usePathname: () => '/products/linen-abaya',
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@ebda/ui', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    useToast: () => ({
      success: ctx.toastSuccess,
      error: ctx.toastError,
      replaceToast: ctx.replaceToast,
    }),
  };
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
vi.mock('../../apps/web/src/templates/shared/ProductCarousel', () => ({
  ProductCarousel: () => null,
}));
// The real path: from tests/unit the '@/' form resolves to no app, so a mock written that way replaces nothing.
vi.mock('../../apps/web/src/lib/api', async importOriginal => {
  const real = await importOriginal<{ api: object }>();
  return {
    ...real,
    // The real client behind, so anything else the page reads keeps working.
    api: Object.assign(Object.create(real.api), {
      beaconProductView: () => {},
      get: vi.fn(async () => ({ data: [] })),
      getProducts: vi.fn(async () => ({ data: [] })),
      post: vi.fn(async () => ctx.answer),
      delete: vi.fn(async () => ctx.answer),
    }),
  };
});

class IO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  ctx.answer = { success: true };
  vi.mocked(api.post).mockClear();
  vi.mocked(api.delete).mockClear();
  ctx.toastSuccess = vi.fn();
  ctx.toastError = vi.fn();
  ctx.replaceToast = vi.fn(() => 'toast-1');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PRODUCT = {
  id: 'p1',
  slug: 'linen-abaya',
  name: 'Linen Abaya',
  nameAr: 'عباية كتان',
  price: 149000,
  inStock: true,
  inventory: 5,
  images: [],
  variants: [],
  options: [],
  categories: [],
};

async function renderHeart() {
  vi.stubGlobal('IntersectionObserver', IO);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  const { default: ProductDetailClient } =
    await import('../../apps/web/src/app/products/[slug]/ProductDetailClient');
  ctx.store = { ...STORES.A, template: 'qamar' };
  render(<ProductDetailClient initialProduct={PRODUCT as never} />);
  return screen.getByRole('button', { name: 'Save to wishlist' });
}

const tap = (button: HTMLElement) =>
  act(async () => {
    fireEvent.click(button);
  });

const refused = (code: string) => ({ success: false, error: { code, message: code } });

describe('product page heart', () => {
  it('a saved product fills the heart and says so', async () => {
    const heart = await renderHeart();
    await tap(heart);
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    expect(ctx.toastSuccess).toHaveBeenCalledWith('Added to wishlist', expect.any(String));
  });

  it.each(['UNAUTHORIZED', 'TOKEN_INVALID', 'TOKEN_REVOKED'])(
    '%s: a signed-out shopper is offered sign-in, not "try again"',
    async code => {
      window.history.pushState(null, '', '/products/linen-abaya');
      const heart = await renderHeart();
      ctx.answer = refused(code);
      await tap(heart);
      expect(heart.getAttribute('aria-pressed')).toBe('false');
      expect(ctx.toastSuccess).not.toHaveBeenCalled();
      expect(ctx.toastError).not.toHaveBeenCalled();
      expect(ctx.replaceToast).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          title: 'Sign in first',
          message: 'Sign in to save this product to your wishlist.',
          action: {
            label: 'Sign In',
            href: '/auth/login?redirect=%2Fproducts%2Flinen-abaya',
            below: true,
          },
        })
      );
    }
  );

  it.each(['NETWORK_ERROR', 'TIMEOUT', 'DUPLICATE_VALUE', 'NOT_FOUND'])(
    '%s: the heart goes back and nothing says "added"',
    async code => {
      const heart = await renderHeart();
      ctx.answer = refused(code);
      await tap(heart);
      expect(api.post).toHaveBeenCalledTimes(1);
      expect(heart.getAttribute('aria-pressed')).toBe('false');
      expect(ctx.toastSuccess).not.toHaveBeenCalled();
      expect(ctx.toastError).toHaveBeenCalledWith(
        'Error',
        'Failed to update wishlist. Please try again.'
      );
    }
  );

  it('a product that is already in the list counts as saved', async () => {
    const heart = await renderHeart();
    ctx.answer = refused('DUPLICATE');
    await tap(heart);
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    expect(ctx.toastSuccess).toHaveBeenCalledWith('Added to wishlist', expect.any(String));
    expect(ctx.toastError).not.toHaveBeenCalled();
  });

  it('a removal that did not happen keeps the heart filled and does not say "removed"', async () => {
    const heart = await renderHeart();
    await tap(heart);
    ctx.toastSuccess.mockClear();
    ctx.answer = refused('NETWORK_ERROR');
    await tap(heart);
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    expect(ctx.toastSuccess).not.toHaveBeenCalled();
    expect(ctx.toastError).toHaveBeenCalled();
  });
});
