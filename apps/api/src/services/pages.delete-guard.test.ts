import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTECTED_PAGE_SLUGS, PagesService, canDeletePage } from './pages.service';

describe('canDeletePage', () => {
  it('a store admin deletes custom pages, Arabic slugs included', () => {
    expect(canDeletePage('store_admin', 'qa-test-page')).toBe(true);
    expect(canDeletePage('store_admin', 'صفحة-اختبار')).toBe(true);
  });
  it('standard pages are protected from a store admin, any case or padding', () => {
    for (const s of PROTECTED_PAGE_SLUGS) expect(canDeletePage('store_admin', s)).toBe(false);
    expect(canDeletePage('store_admin', ' Privacy ')).toBe(false);
  });
  it('only the two admin roles, super admin may remove a shell', () => {
    expect(canDeletePage('super_admin', 'privacy')).toBe(true);
    expect(canDeletePage('customer', 'qa-test-page')).toBe(false);
    expect(canDeletePage(undefined, 'qa-test-page')).toBe(false);
  });
});

describe('listPublicCustom (the sitemap lists only pages the storefront serves)', () => {
  const row = (slug: string, blocks: unknown, blocksAr: unknown, isPublished = true) => ({
    slug,
    title: slug,
    titleAr: null,
    isPublished,
    contentBlocks: blocks,
    contentBlocksAr: blocksAr,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists published custom pages with a body in either language, and nothing else', async () => {
    vi.spyOn(PagesService, 'list').mockResolvedValue([
      row('our-story', [{ type: 'paragraph', text: 'Hello' }], []),
      row('قصتنا', null, [{ type: 'heading', text: 'أهلا' }]),
      // no body: /pages/<slug> answers 404 for it, so it must not be advertised
      row('empty', [], []),
      row('blank', [{ type: 'paragraph', text: '   ' }], [{ type: 'bullets', items: [' '] }]),
      row('draft', [{ type: 'paragraph', text: 'x' }], [], false),
      row('privacy', [{ type: 'paragraph', text: 'x' }], []),
    ] as never);
    const pages = await PagesService.listPublicCustom('s1');
    expect(pages.map(p => p.slug)).toEqual(['our-story', 'قصتنا']);
  });
});
