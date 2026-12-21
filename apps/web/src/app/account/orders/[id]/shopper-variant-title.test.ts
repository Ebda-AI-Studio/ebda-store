import { describe, expect, it } from 'vitest';
import { shopperVariantTitle } from './shopper-variant-title';

describe('shopper order variant labels (row 3303)', () => {
  it.each([
    ['Small', 'صغير'],
    ['Medium', 'متوسط'],
    ['Large', 'كبير'],
  ])('localises standalone %s on Arabic orders only', (variantName, arabic) => {
    expect(shopperVariantTitle({ variantName }, true)).toBe(arabic);
    expect(shopperVariantTitle({ variantName }, false)).toBe(variantName);
  });

  it('preserves the merchant’s Arabic snapshot and custom titles', () => {
    expect(shopperVariantTitle({ variantName: 'Large', variantNameAr: 'مقاس واسع' }, true)).toBe(
      'مقاس واسع'
    );
    expect(shopperVariantTitle({ variantName: 'Large Gift Box' }, true)).toBe('Large Gift Box');
    expect(shopperVariantTitle({ variantName: 'Size 7' }, true)).toBe('مقاس 7');
    expect(shopperVariantTitle({}, true)).toBeNull();
  });
});
