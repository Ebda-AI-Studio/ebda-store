// @vitest-environment jsdom
/**
 * Ruling LEGAL-FINAL-1130: the storefront DEFAULT Privacy and Returns texts (the fallback shown when a merchant has not
 * authored a CMS page) must be true. G1: the database/hosting processor is Cloudflare (no Neon, no Frankfurt, matching
 * the platform privacy policy v1.3). G2: no blanket "sale items are final" (CPL 181/2018 Art 17, Art 28).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

let lang: 'ar' | 'en' = 'en';
let returnWindowDays: number | null | undefined = undefined;
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: ({ fallback }: { fallback: () => React.ReactNode }) => <div>{fallback()}</div>,
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'demo', returnWindowDays } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: lang,
    isRtl: lang === 'ar',
    t: (en: string, ar: string) => (lang === 'ar' ? ar : en),
  }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: String }) }));
vi.mock('./returns/GuestReturnForm', () => ({ default: () => null }));

import PrivacyClient from './privacy/PrivacyClient';
import ReturnsClient from './returns/ReturnsClient';

afterEach(() => {
  cleanup();
  lang = 'en';
  returnWindowDays = undefined;
});

describe('default Privacy text (G1)', () => {
  for (const l of ['en', 'ar'] as const) {
    it(`${l}: names Cloudflare, not Neon or Frankfurt`, () => {
      lang = l;
      const text = render(<PrivacyClient />).container.textContent ?? '';
      expect(text).toContain('Cloudflare');
      expect(text).not.toMatch(/Neon|Frankfurt|فرانكفورت/);
    });
  }
});

describe('default Returns text (G2)', () => {
  for (const l of ['en', 'ar'] as const) {
    it(`${l}: no final-sale claim; states the statutory 14 days when the merchant declared no window`, () => {
      lang = l;
      const text = render(<ReturnsClient />).container.textContent ?? '';
      expect(text).not.toMatch(/final sale|العناصر المخفضة نهائية/);
      expect(text).toMatch(l === 'en' ? /181 of 2018/ : /181 لسنة 2018/);
      expect(text).toMatch(/14/);
      // one statement, consistent with the statute: no "contact the store for the period", no merchant-style
      // conditions, nothing about who pays (open question for the lawyer).
      expect(text).not.toMatch(
        /contact the store|تواصل مع المتجر لمعرفة|original packaging|non-refundable|no cost|دون أي تكلفة|بالإيصال الأصلي|غير قابلة للاسترداد/
      );
    });
  }

  it('a merchant-declared window stays the only number: the statutory line is not added', () => {
    returnWindowDays = 7;
    const text = render(<ReturnsClient />).container.textContent ?? '';
    expect(text).toContain('7-Day Return Policy');
    expect(text).not.toContain('181 of 2018');
    expect(text).not.toMatch(/final sale/);
    // RETURNS-DEFAULT-1221: the page shows only what the merchant set (the window); no invented conditions
    expect(text).not.toContain('original packaging');
    expect(text).not.toContain('non-refundable');
  });
});
