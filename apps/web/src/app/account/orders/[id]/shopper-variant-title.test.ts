import { orderLineVariantTitle } from '@ebda/shared';
import { describe, expect, it } from 'vitest';
import { shopperVariantTitle } from './shopper-variant-title';

function titleFor(item: Parameters<typeof orderLineVariantTitle>[0], ar: boolean) {
  return shopperVariantTitle(orderLineVariantTitle(item, ar), ar, item.variantNameAr);
}

describe('shopper order variant labels (row 3303)', () => {
  it.each([
    ['Small', 'صغير'],
    ['Medium', 'متوسط'],
    ['Large', 'كبير'],
  ])('localises standalone %s on Arabic orders only', (variantName, arabic) => {
    expect(titleFor({ variantName }, true)).toBe(arabic);
    expect(titleFor({ variantName }, false)).toBe(variantName);
  });

  it('preserves the merchant’s Arabic snapshot and custom titles', () => {
    expect(titleFor({ variantName: 'Large', variantNameAr: 'مقاس واسع' }, true)).toBe('مقاس واسع');
    expect(titleFor({ variantName: 'Large', variantNameAr: 'Large' }, true)).toBe('Large');
    expect(titleFor({ variantName: 'Large Gift Box' }, true)).toBe('Large Gift Box');
    expect(titleFor({ variantName: 'Size 7' }, true)).toBe('مقاس 7');
    expect(titleFor({}, true)).toBeNull();
  });
});
