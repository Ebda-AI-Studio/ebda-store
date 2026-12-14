// Finding 43: the cart never says "free" for a place it does not know, unless the order reached its free-over amount.
// Point 7: the Dahab bag link in the header opens a new tab on ctrl / cmd / middle click.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  cartDeliveryIsFree,
  cartDeliveryText,
  type DeliverySummary,
} from '../../apps/web/src/lib/delivery-price';

const fmt = (n: number) => `EGP ${n / 100}`;
const base: DeliverySummary = {
  state: 'free',
  everywhere: true,
  governorate: null,
  minFee: 0,
  maxFee: 0,
  freeOver: null,
};

describe('cart delivery row', () => {
  it('free everywhere with no free-over amount and no known place: no price, no "Free"', () => {
    expect(cartDeliveryText(base, 'en', fmt)).toBeNull();
    expect(cartDeliveryText(base, 'ar', fmt)).toBeNull();
    expect(cartDeliveryIsFree(base)).toBe(false);
  });
  it('free because the order reached the free-over amount: "Free"', () => {
    const s = { ...base, freeByAmount: true };
    expect(cartDeliveryText(s, 'en', fmt)).toBe('Free');
    expect(cartDeliveryText(s, 'ar', fmt)).toBe('مجاني');
    expect(cartDeliveryIsFree(s)).toBe(true);
  });
  it('free for the shopper\'s own place (known governorate): "Free"', () => {
    const s = { ...base, governorate: { en: 'Cairo', ar: 'القاهرة' } };
    expect(cartDeliveryText(s, 'en', fmt)).toBe('Free');
  });
  it('a shop with no delivery rates never shows free', () => {
    const s: DeliverySummary = { ...base, state: 'unset' };
    expect(cartDeliveryText(s, 'en', fmt)).not.toMatch(/free/i);
    expect(cartDeliveryIsFree(s)).toBe(false);
  });
  it('a price that is not free is unchanged', () => {
    expect(cartDeliveryText({ ...base, state: 'one', minFee: 5000, maxFee: 5000 }, 'en', fmt)).toBe(
      'EGP 50'
    );
  });
  it('the API says why a whole-shop answer is free', () => {
    const src = readFileSync(
      path.resolve(__dirname, '../../apps/api/src/services/delivery-summary.service.ts'),
      'utf8'
    );
    expect(src).toContain('freeByAmount');
  });
});

describe('Dahab bag link', () => {
  it('lets a modified or non-primary click through to the browser', () => {
    const src = readFileSync(
      path.resolve(__dirname, '../../apps/web/src/templates/dahab/Header.tsx'),
      'utf8'
    );
    const at = src.indexOf('href={`${urlPrefix}/cart`}');
    const handler = src.slice(at, at + 700);
    const guard = handler.indexOf('e.metaKey || e.ctrlKey');
    expect(guard).toBeGreaterThan(-1);
    expect(handler).toContain('e.button !== 0');
    expect(guard).toBeLessThan(handler.indexOf('e.preventDefault()'));
  });
});
