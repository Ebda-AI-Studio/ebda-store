import { describe, expect, it } from 'vitest';
import { buttonVariants } from './Button';

// Rule 28: every Button size is at least 44px tall at every width, so no size needs a ::before hit-area workaround.
describe('Button tap targets', () => {
  it('every size is 44px or taller (sm and icon-sm are 44px, lg and icon-lg 48px)', () => {
    const h = (size: 'sm' | 'md' | 'lg' | 'icon-sm' | 'icon' | 'icon-lg') =>
      Number(/(?:^|\s)h-(\d+)(?=\s|$)/.exec(buttonVariants({ size }))![1]) * 4;
    for (const size of ['sm', 'md', 'icon-sm', 'icon'] as const) expect(h(size), size).toBe(44);
    for (const size of ['lg', 'icon-lg'] as const) expect(h(size), size).toBe(48);
  });
  it('no size carries the old hit-area pseudo', () => {
    for (const size of ['sm', 'md', 'lg', 'icon-sm', 'icon', 'icon-lg'] as const)
      expect(buttonVariants({ size })).not.toContain('before:-inset-y-1.5');
  });
});
