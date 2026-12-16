// @vitest-environment jsdom
// SNOW-EFFECT-1216: the real layer. aria-hidden, no more than 40 flakes, deterministic, paused on a hidden tab.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { SnowLayer } from '../../apps/web/src/components/SnowLayer';

afterEach(cleanup);

describe('SnowLayer', () => {
  it('is aria-hidden and has 18 flakes (low) or 32 (medium), never more than 40', () => {
    const low = render(<SnowLayer density="low" />);
    const layer = low.getByTestId('snow-layer');
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    expect(layer.querySelectorAll('svg.ebda-flake')).toHaveLength(18);
    cleanup();
    const medium = render(<SnowLayer density="medium" />);
    const n = medium.getByTestId('snow-layer').querySelectorAll('svg.ebda-flake').length;
    expect(n).toBe(32);
    expect(n).toBeLessThanOrEqual(40);
  });
  it('flake sizes stay within 14-25 px and the markup is the same on every render', () => {
    const a = render(<SnowLayer density="medium" />).container.innerHTML;
    cleanup();
    const b = render(<SnowLayer density="medium" />).container.innerHTML;
    expect(a).toBe(b);
    for (const m of a.matchAll(/--s:\s*(\d+)px/g)) {
      expect(Number(m[1])).toBeGreaterThanOrEqual(14);
      expect(Number(m[1])).toBeLessThanOrEqual(25);
    }
  });
  it('pauses while the tab is hidden and resumes when it is shown', () => {
    const { getByTestId } = render(<SnowLayer density="low" />);
    const set = (v: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    set('hidden');
    expect(getByTestId('snow-layer').getAttribute('data-paused')).toBe('true');
    set('visible');
    expect(getByTestId('snow-layer').getAttribute('data-paused')).toBe('false');
  });
});
