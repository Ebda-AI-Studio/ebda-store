/**
 * Two faults seen at 360 px: a long Arabic product name showed half a third line (line-clamp does not clip inside
 * padding), and the phone sort box was capped at 45% and cut "Recommended".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(join(__dirname, '../../apps/web/src', p), 'utf8');

describe('shop at 360 px', () => {
  it('the two-line clamp carries no padding, and its Arabic line is tall enough for the dots', () => {
    const card = read('templates/dahab/ProductCard.tsx');
    // padding of any kind on the clamp shows the top of a third line
    expect(card).toMatch(/<span className="line-clamp-2 rtl:leading-relaxed">\{name\}<\/span>/);
    expect(card).toMatch(/<h3 className="text-\[15px\] leading-normal /);
    // why the Arabic height is on the span: the pack sets the h3's own, which beats any class on it (1.4 cut the dots)
    expect(read('styles/globals.css')).toMatch(
      /html\[dir='rtl'\] \[data-pack='dahab'\] h3,[^{]*\{\s*line-height: 1\.4;/
    );
  });

  it('the name link keeps its invisible tap area', () => {
    expect(read('templates/dahab/ProductCard.tsx')).toMatch(/before:-top-3 before:-bottom-3/);
  });

  it('the phone sort box may take half the row', () => {
    const bar = read('app/products/ProductsFilterSidebar.tsx');
    const classes = /id="products-sort-bar"[\s\S]{0,200}?className="([^"]*)"/.exec(bar)?.[1];
    // whole words: two classes glued together are both lost, and 16px text keeps a phone from zooming in
    expect(classes?.split(/\s+/)).toEqual(
      expect.arrayContaining(['h-11', 'max-w-[50%]', 'px-2', 'text-base', 'sm:text-sm'])
    );
  });
});
