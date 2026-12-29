import { describe, expect, it } from 'vitest';
import { encodeUrlPath } from './url-path-encode';

describe('encodeUrlPath (sitemap URLs)', () => {
  it('encodes an Arabic slug to ASCII', () => {
    const out = encodeUrlPath('/products/مشبك-كاستنج-wasp-سناب-مقاسات-صغيرة-ومتوسطة-وكبيرة');
    expect(out).toBe(
      '/products/%D9%85%D8%B4%D8%A8%D9%83-%D9%83%D8%A7%D8%B3%D8%AA%D9%86%D8%AC-wasp-%D8%B3%D9%86%D8%A7%D8%A8-%D9%85%D9%82%D8%A7%D8%B3%D8%A7%D8%AA-%D8%B5%D8%BA%D9%8A%D8%B1%D8%A9-%D9%88%D9%85%D8%AA%D9%88%D8%B3%D8%B7%D8%A9-%D9%88%D9%83%D8%A8%D9%8A%D8%B1%D8%A9'
    );
    // ASCII only, which is the whole point: Google rejects a raw one.
    expect(/^[\x20-\x7E]*$/.test(out)).toBe(true);
  });

  it('encodes a space and keeps the path separators', () => {
    expect(encodeUrlPath('/products/red shirt')).toBe('/products/red%20shirt');
    expect(encodeUrlPath('/ar/products/red shirt')).toBe('/ar/products/red%20shirt');
  });

  it('does not double-encode an already encoded segment', () => {
    const once = encodeUrlPath('/products/قميص');
    expect(once).toBe('/products/%D9%82%D9%85%D9%8A%D8%B5');
    // Feeding the encoded form back in changes nothing, and never produces %25.
    expect(encodeUrlPath(once)).toBe(once);
    expect(encodeUrlPath('/products/%D9%82%D9%85%D9%8A%D8%B5')).not.toContain('%25');
  });

  it('encodes a literal percent that is not a valid escape', () => {
    expect(encodeUrlPath('/products/50%-off')).toBe('/products/50%25-off');
  });

  it('leaves a plain ASCII path byte-identical', () => {
    for (const path of [
      '/',
      '/products',
      '/products/wasp-snap-100',
      '/ar/products/wasp-snap-100',
      '/pages/about-us',
      '/bundles/summer_set.2026',
    ])
      expect(encodeUrlPath(path)).toBe(path);
  });

  it('keeps a slash that was itself encoded as %2F inside a segment', () => {
    expect(encodeUrlPath('/products/a%2Fb')).toBe('/products/a%2Fb');
  });

  it('drops an unpaired surrogate instead of throwing, so one bad slug cannot 500 the sitemap', () => {
    // encodeURIComponent raises URIError on a lone surrogate. This runs inside the sitemap's page loop.
    const out = encodeUrlPath('/products/a\uD800b');
    expect(out).toBe('/products/ab');
    expect(/^[\x20-\x7E]*$/.test(out)).toBe(true);
    // A genuine pair is not a lone surrogate: an emoji in a slug is encoded, not dropped.
    expect(encodeUrlPath('/products/a\uD83D\uDE00b')).toBe('/products/a%F0%9F%98%80b');
  });
});
