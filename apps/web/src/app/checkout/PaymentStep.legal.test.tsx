// @vitest-environment jsdom
/**
 * Ruling LEGAL-FINAL-1130 (G3, Consumer Protection Law 181/2018 Art 37/38): the store's Terms, Returns & Refunds,
 * Shipping and Privacy pages are reachable from the place-order step, in a new tab, as text (no blocking checkbox).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { LocalePathProvider } from '../../contexts/LocalePathContext';

let lang: 'ar' | 'en' = 'ar';
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: lang,
    isRtl: lang === 'ar',
    t: (en: string, ar: string) => (lang === 'ar' ? ar : en),
  }),
  translations: new Proxy({}, { get: (_t, k) => String(k) }),
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt?: string }) => React.createElement('img', { alt }),
}));

import PaymentStep from './PaymentStep';
import { footerDisabledSlugs } from '../../templates/shared/display-helpers';

afterEach(() => {
  cleanup();
  lang = 'ar';
});

const formData = {
  email: '',
  firstName: 'منى',
  lastName: 'سالم',
  phone: '01012345678',
  governorate: 'Cairo',
  area: 'Nasr City',
  street: 'شارع عباس العقاد',
  building: '12',
  floor: '3',
  apartment: '7',
  landmark: '',
  notes: '',
  address: '',
};
const props = {
  formData: formData as never,
  onEditShipping: () => {},
  paymentProviders: [],
  selectedProvider: 'cod',
  onSelectProvider: () => {},
  isProcessing: false,
  total: 10000,
  formatPrice: (n: number) => String(n),
};
const hrefs = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('[data-testid="checkout-legal-notice"] a')).map(a =>
    a.getAttribute('href')
  );

describe('checkout acceptance notice', () => {
  it('custom-domain store (no language prefix): four links, new tab, no new checkbox', () => {
    const { container, getByTestId } = render(<PaymentStep {...props} />);
    expect(hrefs(container)).toEqual(['/terms', '/returns', '/shipping', '/privacy']);
    for (const a of container.querySelectorAll('[data-testid="checkout-legal-notice"] a')) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
      expect(a.className).toContain('min-h-11');
    }
    expect(getByTestId('checkout-legal-notice').textContent).toContain('بتأكيد طلبك');
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(0);
  });

  it('subdomain store with language-in-the-URL: links carry the page language', () => {
    lang = 'en';
    const { container, getByTestId } = render(
      <LocalePathProvider locale="en">
        <PaymentStep {...props} />
      </LocalePathProvider>
    );
    expect(hrefs(container)).toEqual(['/en/terms', '/en/returns', '/en/shipping', '/en/privacy']);
    expect(getByTestId('checkout-legal-notice').textContent).toContain('By placing your order');
  });

  it('demo store: the pay action is a notice, so no acceptance line', () => {
    const { container } = render(<PaymentStep {...props} isDemo />);
    expect(container.querySelector('[data-testid="checkout-legal-notice"]')).toBeNull();
  });

  it('a page the merchant turned off (410 "Page unavailable") is not linked, same rule as the footer', () => {
    const { container } = render(
      <PaymentStep {...props} disabledPolicySlugs={footerDisabledSlugs(['privacy'], ['returns'])} />
    );
    expect(hrefs(container)).toEqual(['/terms', '/returns', '/shipping']);
    const none = render(
      <PaymentStep {...props} disabledPolicySlugs={['terms', 'returns', 'shipping', 'privacy']} />
    );
    expect(none.container.querySelector('[data-testid="checkout-legal-notice"]')).toBeNull();
  });

  it('returns feature off: the Returns link goes, as in the footer', () => {
    const { container } = render(
      <PaymentStep {...props} disabledPolicySlugs={footerDisabledSlugs([], ['coupons'])} />
    );
    expect(hrefs(container)).toEqual(['/terms', '/shipping', '/privacy']);
  });
});
