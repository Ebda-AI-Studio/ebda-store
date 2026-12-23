import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Register FOUND 2026-12-15 (verifier-e, 390 px): section-name buttons 151x24, zoom pills 96x24 / 53x24. */
describe('builder tap targets at phone width', () => {
  const tree = readFileSync(new URL('./SectionTree.tsx', import.meta.url), 'utf8');
  const canvas = readFileSync(new URL('./Canvas.tsx', import.meta.url), 'utf8');
  it('section-name and block-name buttons are at least 44 px tall', () => {
    expect((tree.match(/flex min-h-11 min-w-0 flex-1 items-center gap-2/g) ?? []).length).toBe(2);
  });
  it('the zoom group and its pills are at least 44 px at every width', () => {
    expect(canvas).toContain('inline-flex min-h-11 items-center rounded-full');
    expect(canvas).toContain('inline-flex min-h-11 min-w-11 items-center');
    expect(canvas).not.toMatch(/(sm:h-6|sm:min-w-0)/);
  });
});
