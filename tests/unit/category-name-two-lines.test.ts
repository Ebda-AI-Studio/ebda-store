/**
 * Ahmad 2026-12-07: a long category name wraps onto two balanced lines instead of being cut to one, on every
 * template that shows a name over or under a category image, with the same card height for one- and two-line
 * names and room for Arabic descenders (the clamp box carries 0.15em of bottom padding).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const T = path.resolve(__dirname, '../../apps/web/src/templates');
const read = (f: string) => readFileSync(path.join(T, f), 'utf8');

const FILES = [
  'base/CategoryCard.tsx',
  'dahab/CategoryCard.tsx',
  'shared/CategoryStrip.tsx',
  'shared/CategoryTiles.tsx',
  'shared/CategoryRail.tsx',
];

describe('category names take two lines', () => {
  it.each(FILES)('%s has no one-line clamp on a category name', f => {
    expect(read(f)).not.toMatch(/line-clamp-1/);
  });

  it.each(FILES)('%s clamps names to two balanced lines with descender room', f => {
    const s = read(f);
    expect(s).toMatch(/line-clamp-2/);
    expect(s).toMatch(/text-balance/);
    expect(s).toMatch(/pb-\[0\.15em\]/);
  });

  it.each(['base/CategoryCard.tsx', 'dahab/CategoryCard.tsx', 'shared/CategoryStrip.tsx'])(
    '%s reserves two lines under the image so card height does not jump',
    f => {
      expect(read(f)).toMatch(/min-h-\[calc\(2lh\+0\.15em\)\]/);
    }
  );
});
