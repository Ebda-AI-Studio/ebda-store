import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ADDRESS_NUMBERS_GRID } from '../../apps/web/src/app/checkout/address-grid';

/** Verifier 2026-12-14: Building / Floor / Apartment inputs misaligned at 500 px (labels wrap to different line counts). */
describe('checkout Building / Floor / Apartment row stays aligned', () => {
  it('every label reserves two lines below sm and the row aligns to the top', () => {
    expect(ADDRESS_NUMBERS_GRID).toContain('[&_label]:min-h-10');
    expect(ADDRESS_NUMBERS_GRID).toContain('items-start');
    expect(ADDRESS_NUMBERS_GRID).toContain('grid-cols-3');
  });
  it('the checkout form uses it for the row holding the three fields', () => {
    const src = readFileSync(
      new URL('../../apps/web/src/app/checkout/CheckoutClient.tsx', import.meta.url),
      'utf8'
    );
    const i = src.indexOf('data-testid="address-numbers-row"');
    expect(i).toBeGreaterThan(0);
    expect(src.slice(i - 80, i)).toContain('ADDRESS_NUMBERS_GRID');
    const row = src.slice(i, i + 1400);
    expect(row).toContain("'Building no.'");
    expect(row).toContain("'Floor (optional)'");
    expect(row).toContain("'Apartment (optional)'");
  });
});
