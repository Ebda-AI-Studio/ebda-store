// @vitest-environment jsdom
/**
 * The two sample texts of a new home page ("Our story" over "Tell customers what makes your products
 * special." and the photo-less "Our edit") are never shown to shoppers while untouched. The editor
 * still shows them, and a merchant who changed anything keeps what they wrote.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getSectionDefinition } from '@ebda/shared';

const ctx = vi.hoisted(() => ({ language: 'en' as 'en' | 'ar' }));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's', look: null, theme: {} }, isPlatform: false }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    useLanguage: () => ({
      language: ctx.language,
      isRtl: ctx.language === 'ar',
      t: (en: string, ar: string) => (ctx.language === 'ar' ? ar : en),
    }),
  };
});

const { ImageTextSection } = await import('../../apps/web/src/builder/sections/ImageTextSection');
const { SignatureSection } = await import('../../apps/web/src/builder/sections/SignatureSection');

const preset = (type: string) =>
  getSectionDefinition(type)!.presets![0].settings as Record<string, unknown>;
const text = (
  settings: Record<string, unknown>,
  editorMode = false,
  language: 'en' | 'ar' = 'en'
) => {
  ctx.language = language;
  return renderToStaticMarkup(
    <ImageTextSection settings={settings as never} editorMode={editorMode} />
  );
};
const collage = (
  settings: Record<string, unknown>,
  blocks: never[] = [],
  editorMode = false,
  language: 'en' | 'ar' = 'en'
) => {
  ctx.language = language;
  return renderToStaticMarkup(
    <SignatureSection
      type="editorial-collage"
      settings={settings}
      blocks={blocks}
      editorMode={editorMode}
    />
  );
};

describe('image with text, as the starter page has it', () => {
  it('untouched: nothing for shoppers, in both languages', () => {
    expect(text(preset('image-text'))).toBe('');
    expect(text(preset('image-text'), false, 'ar')).toBe('');
  });
  it('the editor still shows it so it can be filled in', () => {
    expect(text(preset('image-text'), true)).toContain('Our story');
  });
  it('a written body shows, and so does the starter heading above it', () => {
    const html = text({ ...preset('image-text'), body: 'Made in Cairo since 2019.' });
    expect(html).toContain('Made in Cairo since 2019.');
    expect(html).toContain('Our story');
  });
  it('a written heading over the starter body shows the heading and not the prompt', () => {
    const html = text({ ...preset('image-text'), heading: 'About us' });
    expect(html).toContain('About us');
    expect(html).not.toContain('Tell customers what makes');
  });
  it('a button or a photo keeps the section, without the prompt text', () => {
    const html = text({ ...preset('image-text'), buttonText: 'Shop', buttonLink: '/products' });
    expect(html).toContain('Shop');
    expect(html).not.toContain('Tell customers what makes');
  });
});

describe('the collage "Our edit" with no photo yet', () => {
  it('untouched: nothing for shoppers', () => {
    expect(collage(preset('editorial-collage'))).toBe('');
    expect(collage(preset('editorial-collage'), [], false, 'ar')).toBe('');
  });
  it('the editor shows the hint', () => {
    expect(collage(preset('editorial-collage'), [], true)).not.toBe('');
  });
  it('a title the merchant wrote still shows (type fallback)', () => {
    expect(collage({ ...preset('editorial-collage'), title: 'Winter looks' })).toContain(
      'Winter looks'
    );
  });
  it('photos make it a collage again', () => {
    const blocks = [1, 2].map(i => ({
      id: `p${i}`,
      type: 'photo',
      settings: { image: `https://e.test/${i}.jpg` },
    })) as never[];
    expect(collage(preset('editorial-collage'), blocks)).toContain('Our edit');
  });
});
