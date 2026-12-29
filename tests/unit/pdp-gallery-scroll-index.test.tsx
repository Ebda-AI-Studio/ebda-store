// @vitest-environment jsdom
/**
 * The PDP gallery's prev/next buttons, the arrow keys and the thumbnails all move `selectedImage`,
 * and a scroll effect then glides the strip to that slide. The scroll handler used to take
 * `Math.round(scrollLeft / clientWidth)` from every frame, so a frame in the middle of the glide
 * (0.4 of a slide on the way to slide 1) rounded back to the slide the glide started from, reset the
 * index, and re-targeted the strip to 0: the gallery could never leave photo 1. The handler now takes
 * an index only when the strip sits on a slide boundary. Harness: pdp-sticky-parity.test.tsx.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { STORES } from '../fixtures/builder/homepage-data';

const ctx = vi.hoisted(() => ({
  addItem: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  store: null as unknown as Record<string, unknown>,
  ioCallback: (() => {}) as (e: unknown[]) => void,
  all: [] as Array<(e: unknown[]) => void>,
  lang: undefined as string | undefined,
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
      language: ctx.lang ?? 'en',
      direction: ctx.lang === 'ar' ? 'rtl' : 'ltr',
      isRtl: ctx.lang === 'ar',
      setLanguage: () => {},
      t: (en: string, ar?: string) => (ctx.lang === 'ar' ? (ar ?? en) : en),
    }),
  };
});
vi.mock('../../apps/web/src/contexts/CartContext', () => ({
  useCart: () => ({ items: [], itemCount: 0, total: 0, addItem: ctx.addItem }),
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
vi.mock('../../apps/web/src/templates/shared/ProductCarousel', () => ({
  ProductCarousel: () => null,
}));
// The '@/lib/api' form is inert in tests/unit (the alias is resolved by the importing app, not by a test outside one),
// so the file form is the mock that actually replaces the module. Both are kept, as the baseline this harness came from
// does, and `vi.hoisted` keeps the factory above the hoisted vi.mock calls.
const { apiFactory } = vi.hoisted(() => ({
  apiFactory: (async (importOriginal: () => Promise<Record<string, unknown>>) => {
    const real = await importOriginal();
    return {
      ...real,
      api: {
        beaconProductView: () => {},
        get: vi.fn(async () => ({ data: [] })),
        getProducts: vi.fn(async () => ({ data: [] })),
      },
    };
  }) as (
    importOriginal: () => Promise<Record<string, unknown>>
  ) => Promise<Record<string, unknown>>,
}));
vi.mock('../../apps/web/src/lib/api', apiFactory);
vi.mock('@/lib/api', apiFactory);

class IO {
  constructor(cb: (e: unknown[]) => void) {
    ctx.ioCallback = cb;
    ctx.all.push(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  ctx.addItem = vi.fn(async () => true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const IMAGES = [
  { id: 'i1', url: '/a.webp', alt: 'a' },
  { id: 'i2', url: '/b.webp', alt: 'b' },
  { id: 'i3', url: '/c.webp', alt: 'c' },
];

const SLIDE = 300;

async function renderGallery() {
  vi.stubGlobal('IntersectionObserver', IO);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  const { default: ProductDetailClient } =
    await import('../../apps/web/src/app/products/[slug]/ProductDetailClient');
  ctx.store = { ...STORES.A, template: 'qamar', theme: { ...(STORES.A as any).theme } };
  const p = {
    id: 'p1',
    slug: 'linen-abaya',
    name: 'Linen Abaya',
    nameAr: 'عباية كتان',
    price: 149000,
    inStock: true,
    inventory: 5,
    images: IMAGES,
    variants: [],
    options: [],
    categories: [],
  };
  const { container } = render(
    <ProductDetailClient initialProduct={p as never} layout={undefined as never} />
  );
  const track = container.querySelector(
    '[role="region"][aria-roledescription="carousel"]'
  ) as HTMLElement;
  // jsdom lays nothing out: the strip reports clientWidth 0, which the handler reads as "no strip".
  Object.defineProperty(track, 'clientWidth', { configurable: true, value: SLIDE });
  const status = () => container.querySelector('[data-gallery-status]')!.textContent;
  const frame = (scrollLeft: number) => {
    track.scrollLeft = scrollLeft;
    fireEvent.scroll(track);
  };
  const next = () => container.querySelector('[data-gallery-next]') as HTMLButtonElement;
  const prev = () => container.querySelector('[data-gallery-prev]') as HTMLButtonElement;
  return { track, status, frame, next, prev, container };
}

describe('PDP gallery: the index follows the strip, but only where it comes to rest', () => {
  it('Next reaches photo 2, and a frame in the middle of the glide does not drag the index back', async () => {
    const { status, frame, next } = await renderGallery();
    expect(status()).toBe('Photo 1 of 3');

    fireEvent.click(next());
    expect(status()).toBe('Photo 2 of 3');

    // The glide toward slide 1 passes through 0.4 of a slide; the old handler rounded that to 0.
    frame(SLIDE * 0.4);
    expect(status()).toBe('Photo 2 of 3');

    // and through 1.4 on the way to slide 2, which must not pull the index forward either
    frame(SLIDE * 1.4);
    expect(status()).toBe('Photo 2 of 3');
  });

  it('a swipe that comes to rest on a slide still moves the index', async () => {
    const { status, frame } = await renderGallery();
    frame(SLIDE * 2);
    expect(status()).toBe('Photo 3 of 3');
    frame(SLIDE);
    expect(status()).toBe('Photo 2 of 3');
  });

  it('a frame between two slides is ignored', async () => {
    const { status, frame } = await renderGallery();
    frame(SLIDE * 0.5);
    expect(status()).toBe('Photo 1 of 3');
  });

  it('Previous walks back from the last photo', async () => {
    const { status, frame, prev } = await renderGallery();
    frame(SLIDE * 2);
    expect(status()).toBe('Photo 3 of 3');
    fireEvent.click(prev());
    expect(status()).toBe('Photo 2 of 3');
    fireEvent.click(prev());
    expect(status()).toBe('Photo 1 of 3');
    expect(prev().disabled).toBe(true);
  });
});
