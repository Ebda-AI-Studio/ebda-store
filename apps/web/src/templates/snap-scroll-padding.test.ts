/**
 * LCP guard (home NO_LCP, Yupa 2026-12-11).
 *
 * A horizontal scroll-snap list whose items start after the list's own padding (px-4 ...) snaps to the first item at load:
 * scrollLeft 0 -> 16 fires `scroll` events at ~750 ms. Chrome finalises LCP on that scroll, so a shop whose home
 * has such a list got NO LCP at all (no Lighthouse score). `scroll-px-*` equal to the padding makes the snap point equal the
 * start position, so nothing scrolls. Measured live: without it `largest-contentful-paint` entries = [], with it = 3.
 *
 * Source scan (the failure is a missing class, not a runtime branch): every home-page snap list below must carry `scroll-px-4`
 * (or `scroll-ps-4`), and the ones with `sm:`/`lg:` padding the matching `sm:`/`lg:` scroll padding.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = __dirname;
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');

const LISTS: Array<{ file: string; needs: string[] }> = [
  { file: 'shared/ProductCarousel.tsx', needs: ['snap-x snap-mandatory scroll-px-4'] },
  { file: 'shared/CategoryChips.tsx', needs: ['scroll-px-4 sm:scroll-px-6 lg:scroll-px-8'] },
  { file: 'shared/CategoryStrip.tsx', needs: ['snap-x snap-mandatory scroll-px-4'] },
  { file: 'shared/BlogCarousel.tsx', needs: ['snap-x snap-mandatory scroll-px-4'] },
  { file: 'dahab/CategoryGrid.tsx', needs: ['scroll-px-4 sm:scroll-px-6'] },
  { file: 'dahab/TestimonialRow.tsx', needs: ['scroll-px-4 sm:scroll-px-6'] },
];

describe('snap lists keep their padding as scroll padding (no load-time snap scroll)', () => {
  for (const { file, needs } of LISTS) {
    it(file, () => {
      const src = read(file);
      for (const n of needs) expect(src).toContain(n);
    });
  }

  it('the phone hero source uses image variants, not the raw upload', () => {
    const src = read('shared/HeroBanner.tsx');
    expect(src).toContain('imageSrcSet(mobileSrc, 1280) ?? mobileSrc');
    expect(src).not.toMatch(/<source[^>]*srcSet=\{mobileSrc\}/);
  });
});
