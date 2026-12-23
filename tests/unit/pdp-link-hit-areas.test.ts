/**
 * Register row 882 (TAP-44-1): the product-page text links measured 19-27 px tall as ELEMENT boxes (verifier B, Amelia PDP at 500 px), but
 * each one grows its tap area with an invisible `before:` pseudo-element (a hit area, no visual change). This pins that every one of them
 * still reaches 44 px: measured box height + the pseudo-element's vertical overhang. Reads source from disk (tests/repo-wide-guards.txt).
 *
 * The heights are verifier B's measured element boxes; the overhang is computed from the Tailwind inset classes (1 unit = 4 px).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const PX = 4;
/** Vertical overhang in px of the link's `before:` overlay, from its classes: -inset-y-N, -top-N, -bottom-N (inset-x does not count). */
function overhang(classes: string): number {
  const num = (re: RegExp) => {
    const m = re.exec(classes);
    return m ? Number(m[1]) * PX : 0;
  };
  const y = num(/before:-inset-y-([\d.]+)/);
  const top = num(/before:-top-([\d.]+)/);
  const bottom = num(/before:-bottom-([\d.]+)/);
  return y ? y * 2 : top + bottom;
}
/** The class string of the first element after `marker` that carries a `before:absolute` overlay. */
function overlayClasses(file: string, marker: string): string {
  const src = readFileSync(file, 'utf8');
  const at = src.indexOf(marker);
  expect(at, `${marker} not found in ${file}`).toBeGreaterThan(-1);
  const m = /className="([^"]*before:absolute[^"]*)"/.exec(src.slice(at));
  expect(m, `no before:absolute overlay after ${marker}`).toBeTruthy();
  return m![1]!;
}

const cases: { name: string; file: string; marker: string; box: number }[] = [
  {
    name: '"Returns within 14 days" (trust line)',
    file: 'apps/web/src/components/commerce/TrustLine.tsx',
    marker: 'data-trust="returns"',
    box: 24,
  },
  {
    name: 'Delivery policy link in the accordion',
    file: 'apps/web/src/templates/dahab/ProductDetail.tsx',
    marker: 'href={p.shippingHref}',
    box: 19,
  },
  {
    name: 'Returns policy link in the accordion',
    file: 'apps/web/src/templates/dahab/ProductDetail.tsx',
    marker: 'href={p.returnsHref}',
    box: 19,
  },
  {
    name: 'related-product title link',
    file: 'apps/web/src/templates/dahab/ProductCard.tsx',
    marker: 'text-[15px] leading-normal text-foreground',
    // one 15px line, the link a block with the two-line clamp inside it. Measured at 360 px: 24.4 px in
    // Arabic, 22.5 in English; the smaller one.
    box: 22.5,
  },
];

describe('product-page text links keep a 44 px hit area (register 882)', () => {
  it.each(cases)('$name: box + overlay overhang is at least 44 px', ({ file, marker, box }) => {
    const classes = overlayClasses(file, marker);
    expect(box + overhang(classes)).toBeGreaterThanOrEqual(44);
    // the overlay must be invisible and in the link's own box: absolute, empty content, no background
    expect(classes).toContain("before:content-['']");
    expect(classes).not.toMatch(/before:bg-/);
  });
});
