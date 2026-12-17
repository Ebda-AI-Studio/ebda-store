// @vitest-environment jsdom
/**
 * Live bug ORD-TQ4PC1-Z30B8: the summary showed «Loyalty points -5.10» and a total the server never gave. When the server priced the
 * order without the points, the summary says so and shows no discount line.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', isRtl: true, t: (_en: string, ar: string) => ar }),
  translations: new Proxy({}, { get: (_t, k) => String(k) }),
}));
vi.mock('../../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (v: string | number) => String(v) }),
  useStoreNumerals: () => 'latn',
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => (n: number) => `${n} ج.م` }));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt?: string }) => React.createElement('img', { alt }),
}));

import { OrderSummary } from './OrderSummary';

afterEach(cleanup);

const base = {
  items: [] as never,
  subtotal: 100,
  discount: 0,
  shipping: 0,
  tax: 0,
  taxRatePercent: 0,
  taxIncludedInPrice: false,
  total: 100,
  freeShipping: false,
  couponCode: '',
  onCouponCodeChange: () => {},
  appliedCoupon: null,
  onApplyCoupon: () => {},
  onRemoveCoupon: () => {},
  couponError: '',
};
const loyalty = (over: object) => ({
  points: 510,
  pointsValue: 1,
  minRedeemPoints: 500,
  maxPoints: 510,
  block: null,
  partlyExcluded: false,
  enabled: true,
  onToggle: () => {},
  pointsToRedeem: 510,
  onPointsChange: () => {},
  loyaltyDiscount: 0,
  ...over,
});

describe('loyalty points the server did not apply', () => {
  it('says so in Arabic when the server priced the order without them', () => {
    const { getByRole } = render(
      <OrderSummary {...base} loyalty={loyalty({ notApplied: true })} />
    );
    expect(getByRole('status').textContent).toMatch(/مقدرناش نخصم النقاط/);
  });
  it.each([
    ['no_eligible_goods', /بسعر الجملة أو سعر الكمية/],
    ['program_off', /موقّف استخدام النقاط/],
    ['no_points', /رصيد نقاطك اتغيّر/],
    ['below_minimum', /الحد الأدنى 500 نقطة/],
  ])('and why, from the reason the server gave (%s)', (notAppliedReason, text) => {
    const { getByRole } = render(
      <OrderSummary {...base} loyalty={loyalty({ notApplied: true, notAppliedReason })} />
    );
    expect(getByRole('status').textContent).toMatch(text);
  });
  it('says nothing when the points were applied', () => {
    const { queryByRole } = render(
      <OrderSummary {...base} loyalty={loyalty({ loyaltyDiscount: 510 })} />
    );
    expect(queryByRole('status')).toBeNull();
  });
});
