/**
 * B5.2: a hidden section leaves a 40 px dashed placeholder bar in the EDITOR preview only. The
 * published storefront (editorMode off) renders nothing for it: no placeholder, no marker.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BUILDER_PROTOCOL,
  getSectionDefinition,
  childToParentSchema,
  intentToAction,
  layoutToDefinition,
  reduceDocument,
  resolveLayoutSettings,
} from '@ebda/shared';
import { PRODUCTS, CATEGORIES, TESTIMONIALS } from '../fixtures/builder/homepage-data';

const ctx = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  language: 'en' as 'en' | 'ar',
}));

vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: ctx.store, isPlatform: false, isLoading: false }),
  useStoreUrl: () => (p: string) => p,
  useStoreTheme: () => ctx.store.theme,
  useStoreTemplate: () => ctx.store.template,
  useIsPlatform: () => false,
  useStoreBranding: () => ({ name: ctx.store.name }),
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
  useCart: () => ({ addItem: () => {} }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const { PageRenderer } = await import('../../apps/web/src/builder/render/PageRenderer');

const STORE = {
  id: 's1',
  name: 'Store',
  nameAr: 'متجر',
  template: 'qamar',
  theme: {},
  currency: 'EGP',
  blogEnabled: false,
  description: null,
  descriptionAr: null,
  heroImage: null,
};

const base = layoutToDefinition(resolveLayoutSettings({}, 'qamar'));
const target = base.sections.find(n => n.type === 'category-grid')!;
const def = getSectionDefinition('category-grid')!;
const hiddenDoc = reduceDocument(base, {
  type: 'setSectionHidden',
  id: target.id,
  hidden: true,
}).doc;

function render(editorMode: boolean, language: 'en' | 'ar' = 'en') {
  ctx.store = STORE;
  ctx.language = language;
  return renderToStaticMarkup(
    <PageRenderer
      definition={hiddenDoc}
      templateId="qamar"
      featuredProducts={PRODUCTS as never}
      newArrivals={PRODUCTS.slice(0, 2) as never}
      bestSellers={[PRODUCTS[2], PRODUCTS[0]] as never}
      categories={CATEGORIES as never}
      testimonials={TESTIMONIALS}
      editorMode={editorMode}
    />
  );
}

describe('hidden section placeholder (B5.2)', () => {
  it('editor preview: a dashed 40 px bar named for the section, with a Show button, inside its marker', () => {
    const html = render(true);
    expect(html).toContain(`data-hidden-section="${target.id}"`);
    expect(html).toContain(`${def.labelEn} · hidden`);
    expect(html).toContain('data-builder-action="show-section"');
    expect(html).toContain('border-dashed');
    expect(html).toContain('h-10');
    const bar = html
      .slice(html.indexOf(`data-hidden-section="${target.id}"`))
      .split('data-builder-id')[0];
    expect(bar).not.toContain('line-through');
    // the bar sits inside the section's builder marker, so a click on it selects the section
    const marker = html.indexOf(`data-builder-id="${target.id}"`);
    expect(marker).toBeGreaterThan(-1);
    expect(html.indexOf('data-hidden-section', marker)).toBeGreaterThan(marker);
    expect(html).not.toContain('data-section="categories"');
  });

  it('editor preview in Arabic', () => {
    const html = render(true, 'ar');
    expect(html).toContain(`${def.labelAr} · مخفي`);
    expect(html).toContain('>اظهر<');
  });

  it('published storefront: no placeholder, no marker, no hidden-section style', () => {
    for (const language of ['en', 'ar'] as const) {
      const html = render(false, language);
      expect(html).not.toContain('data-hidden-section');
      expect(html).not.toContain('show-section');
      expect(html).not.toContain('data-builder');
      expect(html).not.toContain('مخفي');
      expect(html).not.toContain('· hidden');
      expect(html).not.toContain('ebda-hidden-in');
      expect(html).not.toContain(`data-section="categories"`);
    }
  });

  it('the Show button asks for hidden=false, the inverse of the toolbar hide', () => {
    expect(
      childToParentSchema.safeParse({
        protocol: BUILDER_PROTOCOL,
        type: 'section-op',
        sectionId: target.id,
        op: 'show',
      }).success
    ).toBe(true);
    expect(
      intentToAction(hiddenDoc, {
        protocol: BUILDER_PROTOCOL,
        type: 'section-op',
        sectionId: target.id,
        op: 'show',
      } as never)?.action
    ).toEqual({ type: 'setSectionHidden', id: target.id, hidden: false });
  });
});
