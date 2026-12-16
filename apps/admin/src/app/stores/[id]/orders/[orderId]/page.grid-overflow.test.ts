import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Register FOUND 2026-12-15 (verifier-e): at 390 px the order page scrolled sideways (scrollWidth 467) because the
 * single grid column had no minmax(0,1fr), so the cards were 435 px wide and started at x=-83. Class names are all a
 * unit test sees; the measured result is in the PR.
 */
describe('order detail grid at phone width', () => {
  const src = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
  it('the page grid has a shrinkable single column below lg', () => {
    const grid = /<div className="([^"]*lg:grid-cols-2[^"]*)">/.exec(src)?.[1] ?? '';
    expect(grid.split(/\s+/)).toContain('grid-cols-[minmax(0,1fr)]');
  });
  it('both card columns can shrink below their content width', () => {
    expect((src.match(/<div className="min-w-0 space-y-4">/g) ?? []).length).toBe(2);
  });
});
