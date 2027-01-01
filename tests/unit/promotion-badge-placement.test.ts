/**
 * The rule that decides where a live promotion appears on a product card, and what the merchant's free-text label does
 * about it. The label path must not be damaged: it renders exactly as it did, and the promotion works around it.
 */
import { describe, expect, it } from 'vitest';
import {
  labelNamesOffer,
  normalizeBadgeText,
  resolvePromotionBadgePlacement,
} from '../../packages/shared/src/commerce/promotion-badge';

const BOGO_EN = 'Buy one, get one free';
const BOGO_AR = 'اشتري واحد وخد واحد مجانًا';

describe('promotion badge placement', () => {
  it('off changes nothing, whatever the label or the offer says', () => {
    expect(resolvePromotionBadgePlacement({ setting: 'off', label: null })).toBe('none');
    expect(resolvePromotionBadgePlacement({ setting: 'off', label: 'STUNNING' })).toBe('none');
    expect(resolvePromotionBadgePlacement({ setting: undefined, label: null })).toBe('none');
  });

  it('auto: no label at all means the offer fills the band', () => {
    expect(resolvePromotionBadgePlacement({ setting: 'auto', label: null })).toBe('band');
    expect(resolvePromotionBadgePlacement({ setting: 'auto', label: '   ' })).toBe('band');
  });

  it('auto: a free-text label keeps the band and the offer moves beside the price', () => {
    expect(
      resolvePromotionBadgePlacement({ setting: 'auto', label: 'STUNNING', offerName: BOGO_AR })
    ).toBe('price-line');
    expect(
      resolvePromotionBadgePlacement({ setting: 'auto', label: 'BESTSELLER', offerName: BOGO_AR })
    ).toBe('price-line');
  });

  it('auto: a label that IS the offer leaves one band and nothing else', () => {
    expect(
      resolvePromotionBadgePlacement({ setting: 'auto', label: BOGO_AR, offerName: BOGO_AR })
    ).toBe('none');
    // Hand-typed with different spacing and case still counts as the same words.
    expect(
      resolvePromotionBadgePlacement({
        setting: 'auto',
        label: '  buy   ONE get one FREE ',
        offerName: BOGO_EN,
      })
    ).toBe('none');
  });

  it('auto: a label equal to the generic buy-one-get-one wording matches too', () => {
    expect(
      resolvePromotionBadgePlacement({
        setting: 'auto',
        label: BOGO_EN,
        offerName: 'Weekend deal',
        offerFallback: BOGO_EN,
      })
    ).toBe('none');
  });

  it('force-price puts the offer beside the price even with no label', () => {
    expect(resolvePromotionBadgePlacement({ setting: 'force-price', label: null })).toBe(
      'price-line'
    );
    expect(resolvePromotionBadgePlacement({ setting: 'force-price', label: 'STUNNING' })).toBe(
      'price-line'
    );
  });

  it('an uncertain match prefers the chip over dropping the offer', () => {
    expect(
      resolvePromotionBadgePlacement({ setting: 'auto', label: 'SALE', offerName: 'Weekend deal' })
    ).toBe('price-line');
  });

  it('normalises the way a person compares text', () => {
    expect(normalizeBadgeText('  Buy   one  ')).toBe('buy one');
    expect(labelNamesOffer(null, BOGO_EN)).toBe(false);
    expect(labelNamesOffer('  ', BOGO_EN)).toBe(false);
    expect(labelNamesOffer(BOGO_EN, BOGO_EN)).toBe(true);
  });
});
