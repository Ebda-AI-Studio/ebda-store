import { describe, expect, it } from 'vitest';
import { hasContentBlocks, withUnwrittenAbout } from '../../apps/api/src/lib/unwritten-about';

describe('unwritten About page joins disabledCmsSlugs (3413)', () => {
  const none = { published: false, hasBlocks: false };
  it('no page and no store text: about is listed', () => {
    expect(
      withUnwrittenAbout(['privacy'], none, { description: '  ', descriptionAr: null })
    ).toEqual(['privacy', 'about']);
  });
  it('a published About page with blocks, or a store description, keeps it out', () => {
    expect(withUnwrittenAbout([], { published: true, hasBlocks: true }, {})).toEqual([]);
    expect(withUnwrittenAbout([], none, { descriptionAr: 'متجر مجوهرات' })).toEqual([]);
  });
  it('an unpublished page with blocks is still hidden; an already listed slug is not doubled', () => {
    expect(withUnwrittenAbout([], { published: false, hasBlocks: true }, {})).toEqual(['about']);
    expect(withUnwrittenAbout(['about'], none, {})).toEqual(['about']);
  });
  it('hasContentBlocks: either language with a block counts', () => {
    expect(hasContentBlocks([], null)).toBe(false);
    expect(hasContentBlocks(undefined, [{ type: 'p' }])).toBe(true);
    expect(hasContentBlocks({ not: 'an array' })).toBe(false);
    // JSON column returned as text (StoreDO)
    expect(hasContentBlocks('[{"type":"p"}]')).toBe(true);
    expect(hasContentBlocks('[]', 'not json')).toBe(false);
  });
});
