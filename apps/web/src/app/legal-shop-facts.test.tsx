// @vitest-environment jsdom
/**
 * Finding 42: the standard terms and privacy texts follow the shop's own facts. A cash-only shop is not told it has
 * a payment gateway; no shop is told about customs (every shop delivers only inside Egypt). A merchant's own text is
 * never touched.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import type { PaymentConfigResponse } from '../lib/accepted-payment-badges';

let config: PaymentConfigResponse | null = null;
vi.mock('../hooks/useStorePaymentConfig', () => ({ useStorePaymentConfig: () => config }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../components', async () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: (
    await vi.importActual<typeof import('../components/CmsPageContent')>(
      '../components/CmsPageContent'
    )
  ).CmsPageContent,
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', name: 'Shop', timezone: 'Africa/Cairo' } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
}));
let lang: 'en' | 'ar' = 'en';
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: lang, t: (en: string, ar: string) => (lang === 'ar' ? ar : en) }),
}));
vi.mock('../hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (n: unknown) => String(n) }),
}));

import TermsClient from './terms/TermsClient';
import PrivacyClient from './privacy/PrivacyClient';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  config = null;
  lang = 'en';
});

const noMerchantPage = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ status: 404, ok: false, json: async () => ({}) }))
  );

const cashOnly: PaymentConfigResponse = {
  methods: {},
  cod: { displayName: 'Cash on Delivery', displayNameAr: 'الدفع عند الاستلام' },
};
const online: PaymentConfigResponse = {
  providers: ['paymob'],
  methods: { paymob: [{ code: 'card' }] },
  cod: cashOnly.cod,
};

describe.each([
  ['terms', TermsClient, 'Terms of Service'],
  ['privacy', PrivacyClient, 'Privacy'],
] as const)('standard %s text', (_name, Page, heading) => {
  it('a cash-only shop is not told it has a payment gateway', async () => {
    noMerchantPage();
    config = cashOnly;
    const { container } = render(<Page />);
    await waitFor(() => expect(container.textContent).toContain(heading));
    expect(container.textContent?.toLowerCase()).not.toContain('gateway');
  });

  it('a shop whose payment ways are not known yet makes no gateway claim', async () => {
    noMerchantPage();
    config = null;
    const { container } = render(<Page />);
    await waitFor(() => expect(container.textContent).toContain(heading));
    expect(container.textContent?.toLowerCase()).not.toContain('gateway');
  });

  it('a shop with an online provider keeps the gateway sentence', async () => {
    noMerchantPage();
    config = online;
    const { container } = render(<Page />);
    await waitFor(() => expect(container.textContent?.toLowerCase()).toContain('gateway'));
  });

  it('Arabic: a cash-only shop has no gateway sentence either', async () => {
    noMerchantPage();
    lang = 'ar';
    config = cashOnly;
    const { container } = render(<Page />);
    await waitFor(() => expect(container.textContent?.length ?? 0).toBeGreaterThan(300));
    expect(container.textContent).not.toContain('بوابة الدفع');
    expect(container.textContent).not.toContain('بوابات الدفع');
  });
});

describe('terms: shipping', () => {
  it('no standard text mentions customs or international orders, in either language', async () => {
    noMerchantPage();
    config = online;
    for (const l of ['en', 'ar'] as const) {
      lang = l;
      const { container, unmount } = render(<TermsClient />);
      await waitFor(() =>
        expect(container.textContent).toContain(l === 'en' ? 'Shipping' : 'الشحن')
      );
      expect(container.textContent?.toLowerCase()).not.toMatch(/customs|international/);
      expect(container.textContent).not.toContain('الجمارك');
      unmount();
    }
  });

  it("a merchant's own text is shown as written, with none of the standard text", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        json: async () => ({
          data: {
            page: {
              id: 'p',
              storeId: 'store-1',
              slug: 'terms',
              contentHtml: '<p>OUR OWN TERMS gateway customs</p>',
            },
          },
        }),
      }))
    );
    config = cashOnly;
    const { container } = render(<TermsClient />);
    await waitFor(() => expect(container.textContent).toContain('OUR OWN TERMS gateway customs'));
    expect(container.textContent).not.toContain('Acceptance of Terms');
  });
});
