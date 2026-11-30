import { describe, expect, it } from 'vitest';
import { buttonVariants } from './Button';

// The 32px sizes keep a 44px tap target through a ::before hit area: on phones, and on every touch screen wider
// than a phone (hidden only for a fine pointer from `sm:` up).
describe('Button hit area', () => {
  for (const size of ['sm', 'icon-sm'] as const) {
    it(`${size} carries the hit-area pseudo, hidden only on a fine pointer from sm up`, () => {
      const cls = buttonVariants({ size });
      expect(cls).toContain('before:-inset-y-1.5');
      expect(cls).toContain('before:absolute');
      expect(cls).toContain('sm:[@media(pointer:fine)]:before:hidden');
      expect(cls).not.toMatch(/(^|\s)sm:before:hidden/);
    });
  }
  it('the 40/44px sizes need no extra hit area', () => {
    for (const size of ['md', 'lg', 'icon', 'icon-lg'] as const) {
      expect(buttonVariants({ size })).not.toContain('before:-inset-y-1.5');
    }
  });
});
