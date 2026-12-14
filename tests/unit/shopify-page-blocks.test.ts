import { describe, expect, it } from 'vitest';
import {
  categorySlugForHandle,
  decodedHandle,
  htmlToPageBlocks,
  pageSlugForHandle,
} from '@api/lib/shopify/page-blocks';

describe('shopify page blocks', () => {
  it('flattens html to paragraphs and bullets, never markup', () => {
    const blocks = htmlToPageBlocks(
      '<h2>Hi</h2><p>One &amp; two</p><script>alert(1)</script><ul><li>a</li><li>b</li></ul><p>End</p>'
    );
    expect(JSON.stringify(blocks)).not.toMatch(/<|script|alert/);
    expect(blocks).toContainEqual({ type: 'bullets', items: ['a', 'b'] });
    expect(blocks.some(b => b.type === 'paragraph' && b.text.includes('One & two'))).toBe(true);
  });
  it('empty or markup-only bodies give no blocks; sizes stay inside the page validator', () => {
    expect(htmlToPageBlocks('')).toEqual([]);
    expect(htmlToPageBlocks('<div><img src="x"></div>')).toEqual([]);
    const big = htmlToPageBlocks(`<p>${'x'.repeat(50_000)}</p>`);
    expect(big[0].type === 'paragraph' && big[0].text.length).toBeLessThanOrEqual(10_000);
    expect(
      htmlToPageBlocks(Array.from({ length: 400 }, (_, i) => `<p>p${i}</p>`).join('')).length
    ).toBeLessThanOrEqual(200);
  });
  it('page slugs are ASCII and valid; an Arabic handle becomes page-<id>', () => {
    const valid = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
    for (const [h, id] of [
      ['about-us', '1'],
      ['Refund Policy!', '2'],
      [encodeURIComponent('من-نحن'), '3'],
      ['---', '4'],
      ['a'.repeat(200), '5'],
    ] as const)
      expect(pageSlugForHandle(h, id)).toMatch(valid);
    expect(pageSlugForHandle(encodeURIComponent('من-نحن'), '3')).toBe('page-3');
  });
  it('category slugs keep Arabic letters; handles decode for the redirect key', () => {
    expect(categorySlugForHandle(encodeURIComponent('مجموعة-الشتاء'), '9')).toBe('مجموعة-الشتاء');
    expect(categorySlugForHandle('!!!', '9')).toBe('collection-9');
    expect(decodedHandle('%D9%85')).toBe('م');
    expect(decodedHandle('%E0%A4%A')).toBe('%E0%A4%A');
  });
});
