/**
 * #1919 — a variant whose price is null inherits the product price. The admin
 * manual-order picker priced it at 0, and the mass-edit grid showed 0.00 and
 * then SAVED 0 as an override for every inheriting variant it loaded (the grid's side is pinned in
 * MassEditModal.sizes.test.tsx: an inheriting size shows the product price and is never sent a price).
 */
import { describe, it, expect } from 'vitest';
import { effectiveVariantPrice } from '../variant-price';

describe('variant price helpers', () => {
  it('a null override sells at the product price', () => {
    expect(effectiveVariantPrice(null, 4500)).toBe(4500);
  });

  it('a real override (including 0) wins', () => {
    expect(effectiveVariantPrice(3000, 4500)).toBe(3000);
    expect(effectiveVariantPrice(0, 4500)).toBe(0);
  });
});
