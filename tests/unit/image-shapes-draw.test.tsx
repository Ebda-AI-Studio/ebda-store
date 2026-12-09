/**
 * Page settings > Image shapes > Product photos / Category photos must change the shop: every
 * product card and category tile draws the chosen shape in every registered template (and in the
 * editor preview from the draft), and a store whose value is its template's own is as before.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  getTemplateBaseline,
  heroAspectCss,
  resolveLayoutSettings,
  type TemplateId,
} from '@ebda/shared';

const storeState = {
  store: {
    id: 's1',
    name: 'Shop',
    slug: 'shop',
    currency: 'EGP',
    theme: {} as Record<string, unknown>,
    look: null as string | null,
    template: 'qamar' as TemplateId,
  },
  layout: undefined as unknown,
};
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => storeState,
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => storeState.store.template,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: 'en',
    isRtl: false,
    t: (en: string) => en,
    setLanguage: () => {},
  }),
  translations: {},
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
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    prefetch: _p,
    ...rest
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) =>
    React.createElement('a', { href, ...rest }, children),
}));

const T = '../../apps/web/src/templates';
const { StorefrontProductCard } = await import(`${T}/shared/StorefrontProductCard`);
const { default: BaseProductCard } = await import(`${T}/base/ProductCard`);
const { default: DahabProductCard } = await import(`${T}/dahab/ProductCard`);
const { ProductCarousel } = await import(`${T}/shared/ProductCarousel`);
const { CategoryStrip } = await import(`${T}/shared/CategoryStrip`);
const { CategoryTiles } = await import(`${T}/shared/CategoryTiles`);
const { CategoryRail } = await import(`${T}/shared/CategoryRail`);
const { default: BaseCategoryCard } = await import(`${T}/base/CategoryCard`);
const { default: DahabCategoryCard } = await import(`${T}/dahab/CategoryCard`);
const { ImageShapesProvider, resolveImageShapes } = await import(`${T}/shared/image-shapes`);

const PRODUCT = {
  id: 'p1',
  name: 'Item',
  nameAr: 'منتج',
  slug: 'item',
  price: 5000,
  images: [{ id: 'i1', url: 'https://example.test/a.jpg', alt: 'a' }],
  inStock: true,
};
const CAT = {
  id: 'c1',
  name: 'Rings',
  nameAr: 'خواتم',
  slug: 'rings',
  image: 'https://e.test/c.jpg',
};

const PRODUCTS: [string, unknown, boolean][] = [
  ['StorefrontProductCard', StorefrontProductCard, false],
  ['base ProductCard', BaseProductCard, false],
  ['dahab ProductCard', DahabProductCard, false],
  ['ProductCarousel', ProductCarousel, true],
];
const CATEGORIES: [string, unknown, boolean][] = [
  ['CategoryStrip', CategoryStrip, true],
  ['CategoryTiles', CategoryTiles, true],
  ['CategoryRail', CategoryRail, true],
  ['base CategoryCard', BaseCategoryCard, false],
  ['dahab CategoryCard', DahabCategoryCard, false],
];
const TEMPLATES: TemplateId[] = ['dahab', 'qamar', 'souq', 'jasmine', 'lamma'];

function draw(Comp: unknown, many: boolean, kind: 'product' | 'category') {
  const props = many
    ? kind === 'product'
      ? { products: [PRODUCT], isRtl: false, currency: 'EGP' }
      : { categories: [CAT], isRtl: false, pack: storeState.store.template }
    : kind === 'product'
      ? { product: PRODUCT, isRtl: false, currency: 'EGP' }
      : { category: CAT, isRtl: false };
  return renderToStaticMarkup(React.createElement(Comp as never, props as never));
}
function setup(tpl: TemplateId, sizing: Record<string, string>) {
  storeState.store.template = tpl;
  storeState.layout = { sizing: { ...getTemplateBaseline(tpl).sizing, ...sizing } };
}
const other = (
  tpl: TemplateId,
  key: 'productImageAspect' | 'categoryImageAspect',
  skip: string[]
) =>
  (key === 'productImageAspect' ? ['1:1', '3:4'] : ['1:1', '3:4', '2:3']).filter(
    v => v !== getTemplateBaseline(tpl).sizing[key] && !skip.includes(v)
  );

describe.each(PRODUCTS)('product photos: %s', (_n, Comp, many) => {
  for (const tpl of TEMPLATES) {
    it(`${tpl}: a different shape is drawn, the template's own is as before`, () => {
      setup(tpl, {});
      const before = draw(Comp, many, 'product');
      setup(tpl, { productImageAspect: getTemplateBaseline(tpl).sizing.productImageAspect });
      expect(draw(Comp, many, 'product')).toBe(before);
      for (const v of other(tpl, 'productImageAspect', [])) {
        setup(tpl, { productImageAspect: v });
        const html = draw(Comp, many, 'product');
        expect(html).toContain(v === '1:1' ? 'aspect-square' : 'aspect-[3/4]');
        expect(html).not.toBe(before);
      }
    });
  }
});

describe.each(CATEGORIES)('category photos: %s', (_n, Comp, many) => {
  for (const tpl of TEMPLATES) {
    it(`${tpl}: a different shape is drawn, the template's own is as before`, () => {
      setup(tpl, {});
      const before = draw(Comp, many, 'category');
      setup(tpl, { categoryImageAspect: getTemplateBaseline(tpl).sizing.categoryImageAspect });
      expect(draw(Comp, many, 'category')).toBe(before);
      for (const v of other(tpl, 'categoryImageAspect', [])) {
        setup(tpl, { categoryImageAspect: v });
        const html = draw(Comp, many, 'category');
        const cls = v === '1:1' ? 'aspect-square' : v === '3:4' ? 'aspect-[3/4]' : 'aspect-[2/3]';
        expect(html).toContain(cls);
        // a tile that is square by default (Dahab's baseline names 3:4 but its strips draw squares)
        if (!before.includes(cls)) expect(html).not.toBe(before);
      }
    });
  }
});

describe('a store that never chose a shape is drawn exactly as before', () => {
  for (const tpl of TEMPLATES) {
    it(`${tpl}: the layout a new store and a saved store resolve to makes no choice`, () => {
      const fresh = resolveLayoutSettings({ trustStrip: { items: [] } }, tpl);
      // what the layout PUT writes back: the whole resolved layout, sizing included
      const saved = resolveLayoutSettings(resolveLayoutSettings({}, tpl), tpl);
      for (const layout of [fresh, saved]) {
        expect(resolveImageShapes(layout.sizing, tpl)).toEqual({ product: '', category: '' });
        expect(heroAspectCss(layout.sizing?.heroAspect, tpl)).toBeUndefined();
      }
    });
  }
});

describe('editor preview', () => {
  it('draws the draft choice, not the saved store layout', () => {
    setup('qamar', {});
    const html = renderToStaticMarkup(
      React.createElement(
        ImageShapesProvider as never,
        {
          value: resolveImageShapes(
            { productImageAspect: '3:4', categoryImageAspect: '2:3' } as never,
            'qamar'
          ),
        } as never,
        React.createElement(
          BaseProductCard as never,
          { product: PRODUCT, isRtl: false, currency: 'EGP' } as never
        ),
        React.createElement(BaseCategoryCard as never, { category: CAT, isRtl: false } as never)
      )
    );
    expect(html).toContain('aspect-[3/4]');
    expect(html).toContain('aspect-[2/3]');
  });
});
