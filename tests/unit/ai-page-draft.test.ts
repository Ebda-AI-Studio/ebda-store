/**
 * AI "create a page" (register row 511): the proposal is data, vetted against THIS store's existing slugs, never overwriting, never markup,
 * buttons only to the store's own paths, and always an unpublished draft. Imports the source path: the pure module has no I/O.
 */
import { describe, it, expect } from 'vitest';
import { aiPageDraftSchema, vetAiPageDraft } from '../../packages/shared/src/builder/ai-page-draft';

const draft = (over: Record<string, unknown> = {}) => ({
  slug: 'size-guide',
  titleEn: 'Size guide',
  titleAr: 'دليل المقاسات',
  blocksEn: [
    { type: 'heading', level: 2, text: 'How to measure' },
    { type: 'paragraph', text: 'Use a soft tape.' },
  ],
  blocksAr: [{ type: 'paragraph', text: 'استخدم شريط قياس.' }],
  summaryEn: 'A size guide page',
  summaryAr: 'صفحة دليل المقاسات',
  ...over,
});
const parse = (over: Record<string, unknown> = {}) => aiPageDraftSchema.safeParse(draft(over));

describe('the draft schema', () => {
  it('accepts a plain text page', () => expect(parse().success).toBe(true));
  it.each([
    ['markup in a title', { titleEn: 'a <script>x</script>' }],
    ['markup in a paragraph', { blocksEn: [{ type: 'paragraph', text: '<b>x</b>' }] }],
    [
      'an image block (the model never invents an image)',
      { blocksEn: [{ type: 'image', url: 'https://x/y.jpg', alt: 'a' }] },
    ],
    [
      'a button to another site',
      { blocksEn: [{ type: 'button', label: 'Go', url: 'https://evil.example' }] },
    ],
    [
      'a protocol-relative button url',
      { blocksEn: [{ type: 'button', label: 'Go', url: '//evil.example' }] },
    ],
    [
      'a javascript: url',
      { blocksEn: [{ type: 'button', label: 'Go', url: 'javascript:alert(1)' }] },
    ],
    ['no blocks', { blocksEn: [] }],
    [
      'too many blocks',
      {
        blocksEn: Array.from({ length: 15 /* one over the schema cap of 14 blocks */ }, () => ({
          type: 'paragraph',
          text: 'x',
        })),
      },
    ],
    ['an unknown key', { extra: 1 }],
    ['an empty bullets list', { blocksEn: [{ type: 'bullets', items: [] }] }],
  ])('refuses %s', (_n, over) => expect(parse(over).success).toBe(false));
  it('keeps a button to an internal path', () =>
    expect(
      parse({ blocksEn: [{ type: 'button', label: 'Shop', url: '/products/ring' }] }).success
    ).toBe(true));
});

describe('vetting against the store', () => {
  const ok = (over = {}, existing: string[] = []) =>
    vetAiPageDraft(aiPageDraftSchema.parse(draft(over)), new Set(existing));
  it('keeps a free slug and saves it as an unpublished draft', () => {
    const r = ok();
    expect(r).toMatchObject({
      ok: true,
      page: { slug: 'size-guide', slugChanged: false, isPublished: false },
    });
  });
  it('never takes an existing slug: it picks the next free one', () => {
    expect(ok({}, ['size-guide'])).toMatchObject({
      ok: true,
      page: { slug: 'size-guide-2', slugChanged: true },
    });
    expect(ok({}, ['size-guide', 'size-guide-2'])).toMatchObject({
      ok: true,
      page: { slug: 'size-guide-3' },
    });
  });
  it('never takes a standard page slug', () => {
    expect(ok({ slug: 'privacy' })).toMatchObject({
      ok: true,
      page: { slug: 'privacy-2', slugChanged: true },
    });
    expect(ok({ slug: 'About' })).toMatchObject({ ok: true, page: { slug: 'about-2' } });
  });
  it("another store's slugs do not count (only the set it is given)", () => {
    expect(ok({}, [])).toMatchObject({ ok: true, page: { slug: 'size-guide' } });
  });
  it('a model slug that is not a slug is normalised, or refused when nothing is left', () => {
    expect(ok({ slug: 'Size Guide!!' })).toMatchObject({ ok: true, page: { slug: 'size-guide' } });
    expect(ok({ slug: '!!!' })).toEqual({ ok: false, code: 'BAD_SLUG' });
  });
  it('no free slug among -2..-9 is refused, not overwritten', () => {
    const taken = ['size-guide', ...Array.from({ length: 8 }, (_, i) => `size-guide-${i + 2}`)];
    expect(ok({}, taken)).toEqual({ ok: false, code: 'NO_FREE_SLUG' });
  });
  it('the slug keeps Arabic letters', () =>
    expect(ok({ slug: 'دليل المقاسات' })).toMatchObject({
      ok: true,
      page: { slug: 'دليل-المقاسات' },
    }));
});
