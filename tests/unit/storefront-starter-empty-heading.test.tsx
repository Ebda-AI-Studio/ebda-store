/**
 * UI/UX M3 (brief B4): owner-only StarterSlot, one EmptyState per pack, one heading alignment per look.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';

const WEB = join(__dirname, '../../apps/web/src');
const src = (p: string) => readFileSync(join(WEB, p), 'utf8');

const ctx = vi.hoisted(() => ({ language: 'ar' as 'en' | 'ar' }));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's', theme: {}, template: 'dahab' }, isLoading: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'dahab',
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

const { StarterSlot } = await import('../../apps/web/src/templates/shared/StarterSlot');
const { EditorModeProvider } = await import('../../apps/web/src/builder/render/editor-mode');
const { headingAlign, MOMENT_SECTIONS, getPackStyles } =
  await import('../../apps/web/src/templates/shared/pack-styles');
const { SectionHeading } = await import('../../apps/web/src/templates/shared/SectionHeading');
const { SectionHeader } = await import('../../apps/web/src/builder/sections/SectionHeader');
const { DahabSectionHeading } = await import('../../apps/web/src/templates/dahab/ui');
const DahabEmptyState = (await import('../../apps/web/src/templates/dahab/EmptyState')).default;
const BaseEmptyState = (await import('../../apps/web/src/templates/base/EmptyState')).default;
const { translations } = await import('../../apps/web/src/contexts/LanguageContext');

const SECTIONS = ['hero', 'products', 'categories', 'testimonials'] as const;

describe('StarterSlot is owner/preview only', () => {
  for (const section of SECTIONS) {
    it(`${section}: nothing for a visitor, a slot in the editor preview`, () => {
      expect(renderToStaticMarkup(<StarterSlot section={section} pack="dahab" />)).toBe('');
      const html = renderToStaticMarkup(
        <EditorModeProvider value={true}>
          <StarterSlot section={section} pack="dahab" />
        </EditorModeProvider>
      );
      expect(html).toContain(`data-starter-slot="${section}"`);
      expect(html).toContain('border-dashed');
      expect(html).toContain(translations['Only you can see this']);
      expect(html).not.toContain('<svg');
    });
  }
  it('an owner session (reserved prop) also renders it', () => {
    expect(renderToStaticMarkup(<StarterSlot section="products" owner />)).toContain(
      'data-starter-slot="products"'
    );
  });
  it('products and categories open the matching admin page; testimonials has no button', () => {
    const slot = (section: (typeof SECTIONS)[number]) =>
      renderToStaticMarkup(
        <EditorModeProvider value={true}>
          <StarterSlot section={section} />
        </EditorModeProvider>
      );
    expect(slot('products')).toMatch(/open-admin"[^>]*data-builder-target="products"/);
    expect(slot('categories')).toMatch(/open-admin"[^>]*data-builder-target="categories"/);
    expect(slot('testimonials')).not.toContain('<button');
    expect(slot('hero')).toContain(translations['Add photo']);
  });
  it('the empty branch of every list component renders it, not null', () => {
    for (const f of [
      'templates/shared/ProductCarousel.tsx',
      'templates/shared/CategoryStrip.tsx',
      'templates/shared/CategoryTiles.tsx',
      'templates/shared/CategoryRail.tsx',
      'templates/shared/TestimonialRow.tsx',
      'templates/shared/HeroSlider.tsx',
      'builder/sections/FeaturedCollectionSection.tsx',
      'builder/sections/CollectionListSection.tsx',
    ])
      expect(src(f), f).toContain('<StarterSlot');
  });
});

describe('one EmptyState per pack, used by every empty list', () => {
  it('the six lists go through the pack EmptyState (import check)', () => {
    expect(src('app/products/ProductsClient.tsx')).toContain('<PackEmptyState'); // products + category page
    expect(src('app/categories/CategoriesClient.tsx')).toContain('<PackEmptyState');
    expect(src('components/EmptyStateKit.tsx')).toContain('<PackEmptyState'); // search + wishlist top block
    expect(src('app/search/SearchClient.tsx')).toContain('<EmptyStateKit');
    expect(src('app/wishlist/WishlistClient.tsx')).toContain('<EmptyStateKit');
    expect(src('templates/base/ProductGrid.tsx')).toContain("from './EmptyState'");
    expect(src('templates/dahab/ProductGrid.tsx')).toContain("from './EmptyState'");
    // no English-only empty line left behind in the grids
    expect(src('templates/dahab/ProductGrid.tsx')).not.toContain('No pieces to show yet');
    expect(src('templates/base/ProductGrid.tsx')).not.toContain("'No products'");
  });
  it('each pack empty state is centred with no icon and one button', () => {
    for (const E of [BaseEmptyState, DahabEmptyState]) {
      const html = renderToStaticMarkup(
        <E title="t" description="d" ctaLabel="go" ctaHref="/x" icon={<svg />} />
      );
      expect(html).toContain('text-center');
      expect(html).toContain('max-w-[360px]');
      expect(html.match(/<a /g)?.length).toBe(1);
      // the passed icon is dropped: the only <svg> allowed is a button's own arrow
      expect(html.match(/<svg/g)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(renderToStaticMarkup(<E title="t" icon={<svg />} />)).not.toContain('<svg');
    }
  });
  it('every Arabic string of the brief is in the messages', () => {
    for (const k of [
      'No products here yet.',
      'No products match these filters.',
      'No categories yet.',
      'No results for "{q}".',
      'Nothing saved yet.',
    ])
      expect((translations as Record<string, string>)[k]).toBeTruthy();
  });
});

describe('one heading alignment per look', () => {
  const PACKS = ['base', 'dahab', 'qamar', 'souq', 'jasmine', 'lamma'] as const;
  const NON_MOMENT = [
    'hero',
    'category-grid',
    'product-carousel',
    'best-sellers',
    'new-arrivals',
    'testimonials',
    'trust-badges',
    'collection-list',
    'featured-collection',
    'gift-finder',
    'steps',
    'shop-the-look',
  ];
  it('every pack declares sectionHeadingAlign explicitly as start', () => {
    for (const p of PACKS) expect(getPackStyles(p).sectionHeadingAlign, p).toBe('start');
  });
  it('dahab: every non-moment section resolves start, moments centre, a zone override wins', () => {
    for (const t of NON_MOMENT) expect(headingAlign('dahab', t), t).toBe('start');
    for (const t of MOMENT_SECTIONS) expect(headingAlign('dahab', t), t).toBe('center');
    expect(headingAlign('dahab', 'product-carousel', 'center')).toBe('center');
    expect(headingAlign('dahab', 'newsletter', 'end')).toBe('end');
  });
  it('dahab headings render text-start (DOM), none centred', () => {
    const shared = renderToStaticMarkup(<SectionHeading title="T" pack="dahab" isRtl />);
    expect(shared).toMatch(/<h2[^>]*class="[^"]*text-start/);
    expect(shared).not.toContain('text-center');
    const dahab = renderToStaticMarkup(<DahabSectionHeading title="T" />);
    expect(dahab).not.toContain('text-center');
    const builder = renderToStaticMarkup(<SectionHeader title="T" />);
    expect(builder).not.toContain('text-center');
    // a moment section keeps its centre
    expect(
      renderToStaticMarkup(<SectionHeading title="T" pack="dahab" sectionType="newsletter" />)
    ).toContain('text-center');
  });
  it('the heading call sites resolve through the one helper', () => {
    for (const f of [
      'templates/shared/SectionHeading.tsx',
      'templates/dahab/ui.tsx',
      'templates/base/ProductGrid.tsx',
      'builder/sections/SectionHeader.tsx',
      'builder/sections/TrustBadgesSection.tsx',
    ])
      expect(src(f), f).toContain('headingAlign(');
    expect(src('templates/dahab/TestimonialRow.tsx')).not.toContain('align="center"');
  });
});
