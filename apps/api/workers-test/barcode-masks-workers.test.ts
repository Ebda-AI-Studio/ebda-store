import { describe, expect, it } from 'vitest';
import { renderBarcodePng } from '../src/lib/barcode-png/render';

// Design note docs/design/api-bundle-barcode-masks-lazy-module.md: the shape masks are their own Worker module, picked by the
// Cloudflare-Workers user agent. On real workerd a wrong specifier would only show as silent number-as-text emails, so this
// calls the real renderBarcodePng with a shaped barcode and fails if it fell back to plain or the module did not load.
describe('barcode shape masks module on workerd', () => {
  it('renders a shaped PNG from the lazily loaded masks (no plain fallback, mask dimensions)', async () => {
    const out = await renderBarcodePng({ value: 'ORD-T5JK9Q-AB3XY', shape: 'palm' });
    expect(out.shape).toBe('palm');
    expect(out.width).toBe(720); // the palm mask is 720 x 883; plain bars are 616 wide
    expect(out.height).toBe(883);
    expect(Array.from(out.png.slice(0, 4))).toEqual([137, 80, 78, 71]);
  });
});
