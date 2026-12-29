/**
 * The promotion badge on the three product cards, rendered for real (server-side markup, like the custom-badge render
 * test). One rule decides the placement and the merchant's free-text label always keeps its slot:
 *
 *   off                     nothing is drawn, on any card, whatever the label says
 *   auto, no label          the offer fills the label's slot, in the label's own markup
 *   auto, a free-text label  the label keeps its slot and the offer appears beside the price
 *   auto, the label IS the offer   one badge, nothing extra (no second copy of the same words)
 *   force-price             beside the price even with no label
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const offerState = {
  offer: null as null | { name: string | null; nameAr: string | null; buyOneGetOneFree: boolean },
  /** The product ids the cards asked about, in render order: undefined = the card asked for nothing. */
  asks: [] as (string | undefined)[],
};
const storeState = {
  store: {
    id: 'store-1',
    name: 'Test Store',
    slug: 'test',
    currency: 'EGP',
    theme: {} as Record<string, unknown>,
  },
  layout: undefined as Record<string, unknown> | undefined,
};
const languageState = { language: 'en' as 'en' | 'ar' };

vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => storeState,
  useStoreUrl: () => (path: string) => path,
  useStoreTemplate: () => 'qamar',
}));

vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: languageState.language,
    isRtl: languageState.language === 'ar',
    t: (en: string, ar?: string) => (languageState.language === 'ar' ? (ar ?? en) : en),
    setLanguage: () => {},
  }),
  translations: {} as Record<string, string>,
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
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) =>
    React.createElement('a', { href, ...rest }, children),
}));

// The page's batched offer request, pinned per case.
vi.mock('../../lib/product-offers', () => ({
  useProductOffer: (_storeId: string | undefined, productId: string | undefined) => {
    offerState.asks.push(productId);
    return offerState.offer;
  },
}));

const { StorefrontProductCard } = await import('./StorefrontProductCard');
const { default: BaseProductCard } = await import('../base/ProductCard');
const { default: DahabProductCard } = await import('../dahab/ProductCard');

const PRODUCT = {
  id: 'p1',
  name: 'Ceramic mug set',
  nameAr: 'طقم أكواب سيراميك',
  slug: 'ceramic-mug-set',
  price: 24900,
  images: [{ id: 'i1', url: 'https://example.test/a.jpg', alt: 'a' }],
  inStock: true,
};

const OFFER = { name: 'Buy one get one', nameAr: 'اشتري واحد وخد واحد', buyOneGetOneFree: true };
const LABEL = { badgeLabel: 'STUNNING', badgeLabelAr: 'STUNNING' };
const LABEL_IS_OFFER = { badgeLabel: 'Buy one get one', badgeLabelAr: 'اشتري واحد وخد واحد' };

const CARDS = [
  ['shared/StorefrontProductCard', StorefrontProductCard],
  ['base/ProductCard', BaseProductCard],
  ['dahab/ProductCard', DahabProductCard],
] as const;

/** The store's card display setting (a StoreTheme flag, set where the other card options are). */
function themeWith(setting: 'off' | 'auto' | 'force-price'): Record<string, unknown> {
  return { promotionBadge: setting };
}

function render(
  Card: (typeof CARDS)[number][1],
  product: Record<string, unknown>,
  {
    language = 'en' as 'en' | 'ar',
    setting = 'auto' as 'off' | 'auto' | 'force-price' | null,
    extraTheme = {} as Record<string, unknown>,
  } = {}
): string {
  languageState.language = language;
  storeState.store.theme = { ...(setting ? themeWith(setting) : {}), ...extraTheme };
  return renderToStaticMarkup(
    React.createElement(Card as never, {
      product: product as never,
      isRtl: language === 'ar',
      currency: 'EGP',
    })
  );
}

const IN_SLOT = 'data-badge="promotion"';
const ON_PRICE = 'data-badge="promotion-price"';

beforeEach(() => {
  offerState.offer = null;
  offerState.asks = [];
});

describe('promotion badge placement on the product cards', () => {
  it.each(CARDS)('%s: off draws nothing, whatever the label says', (_name, Card) => {
    offerState.offer = OFFER;
    for (const product of [PRODUCT, { ...PRODUCT, ...LABEL }, { ...PRODUCT, ...LABEL_IS_OFFER }]) {
      const html = render(Card, product, { setting: 'off' });
      expect(html).not.toContain(IN_SLOT);
      expect(html).not.toContain(ON_PRICE);
    }
  });

  it.each(CARDS)('%s: auto with no label puts the offer in the label slot', (_name, Card) => {
    offerState.offer = OFFER;
    const html = render(Card, PRODUCT);
    expect(html).toContain(IN_SLOT);
    expect(html).toContain('Buy one get one');
    expect(html).not.toContain(ON_PRICE);
  });

  it.each(CARDS)(
    '%s: auto with a free-text label keeps the label and puts the offer beside the price',
    (_name, Card) => {
      offerState.offer = OFFER;
      const html = render(Card, { ...PRODUCT, ...LABEL });
      expect(html).toContain('STUNNING');
      expect(html).toContain(ON_PRICE);
      // Exactly one badge in the photo: the label's. The offer never takes that slot from it.
      expect(html).not.toContain(IN_SLOT);
    }
  );

  it.each(CARDS)(
    '%s: auto with a label that IS the offer draws one badge and no second copy',
    (_name, Card) => {
      offerState.offer = OFFER;
      const html = render(Card, { ...PRODUCT, ...LABEL_IS_OFFER });
      expect(html).not.toContain(IN_SLOT);
      expect(html).not.toContain(ON_PRICE);
      // One chip with the merchant's words (the link's aria-label repeats them for screen readers; that is the
      // label's own announcement, not a second badge).
      expect(html.match(/>Buy one get one</g)?.length).toBe(1);
    }
  );

  it.each(CARDS)('%s: force-price puts the offer beside the price with no label', (_name, Card) => {
    offerState.offer = OFFER;
    const html = render(Card, PRODUCT, { setting: 'force-price' });
    expect(html).toContain(ON_PRICE);
    expect(html).not.toContain(IN_SLOT);
  });

  it.each(CARDS)(
    '%s: Arabic falls back to the English offer name when there is no Arabic one',
    (_name, Card) => {
      offerState.offer = { ...OFFER, nameAr: null };
      const html = render(Card, PRODUCT, { language: 'ar' });
      expect(html).toContain('Buy one get one');
    }
  );

  it.each(CARDS)(
    '%s: off (and a store that never set it) asks the API for no offers at all',
    (_name, Card) => {
      offerState.offer = OFFER;
      offerState.asks = [];
      render(Card, PRODUCT, { setting: 'off' });
      expect(offerState.asks).toEqual([undefined]);
      offerState.asks = [];
      render(Card, PRODUCT, { setting: null });
      expect(offerState.asks).toEqual([undefined]);
      offerState.asks = [];
      render(Card, PRODUCT, { setting: 'auto' });
      expect(offerState.asks).toEqual(['p1']);
    }
  );

  it('dahab: a sale or New badge already wears the only slot, so the offer goes beside the price', () => {
    offerState.offer = OFFER;
    // Dahab's single slot is badge = custom ?? discount ?? New. A product on sale wears the discount, one marked new
    // wears New; either way the slot is taken and a banded offer would land on top of it.
    const saleHtml = render(
      DahabProductCard,
      { ...PRODUCT, compareAtPrice: 34900, isNew: true },
      { extraTheme: { showNewBadge: true } }
    );
    expect(saleHtml.match(/data-badge="sale"/g)?.length).toBe(1);
    expect(saleHtml).not.toContain(IN_SLOT);
    expect(saleHtml).toContain(ON_PRICE);

    const newHtml = render(
      DahabProductCard,
      { ...PRODUCT, isNew: true },
      { extraTheme: { showNewBadge: true } }
    );
    expect(newHtml).not.toContain('data-badge="sale"');
    expect(newHtml).not.toContain(IN_SLOT);
    expect(newHtml).toContain(ON_PRICE);
  });

  it.each(CARDS)('%s: no offer draws nothing even with the setting on', (_name, Card) => {
    offerState.offer = null;
    const html = render(Card, PRODUCT);
    expect(html).not.toContain(IN_SLOT);
    expect(html).not.toContain(ON_PRICE);
  });
});
