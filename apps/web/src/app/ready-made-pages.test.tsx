// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

/** The ready-made pages speak in the owner's name: they may not promise what the owner never chose. */
const s = vi.hoisted(() => ({
  lang: 'ar' as 'ar' | 'en',
  config: null as unknown,
  store: {} as Record<string, unknown>,
}));
vi.mock('../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../components/StoreLink', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({ store: s.store }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: s.lang,
    t: (en: string, ar: string) => (s.lang === 'ar' ? ar : en),
  }),
  translations: { Email: 'البريد', Phone: 'الموبايل' },
}));
vi.mock('../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: (v: string) => v }) }));
vi.mock('../hooks/useStorePaymentConfig', () => ({ useStorePaymentConfig: () => s.config }));
vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@ebda/ui', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  Input: () => null,
  Textarea: () => null,
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import FAQClient from './faq/FAQClient';
import ContactClient from './contact/ContactClient';

afterEach(cleanup);

/** Opens every answer once and returns all the text shown. */
function faqText(el = <FAQClient />): string {
  const { container } = render(el);
  let all = container.textContent ?? '';
  for (const b of screen.getAllByRole('button')) {
    fireEvent.click(b);
    all += container.textContent;
  }
  return all;
}

describe('questions page without owner answers', () => {
  it.each(['ar', 'en'] as const)('%s: cash only names cash, never a card', lang => {
    s.lang = lang;
    s.config = { methods: {}, cod: {} };
    const text = faqText();
    expect(text).toContain(lang === 'ar' ? 'الدفع عند الاستلام' : 'Cash on Delivery');
    expect(text).not.toMatch(/\bcards?\b|كروت|بطاقة/i);
    expect(text).not.toMatch(/1 hour|خلال ساعة|gift|هدايا/i);
  });

  it('names a card only when a card method is on, and nothing while unknown', () => {
    s.lang = 'en';
    s.config = { methods: { p: [{ code: 'card' }] }, cod: null };
    expect(faqText()).toContain('You can pay with: Card.');
    cleanup();
    s.config = null;
    expect(faqText()).not.toContain('You can pay with');
  });

  it("the owner's own answers are shown unchanged", () => {
    s.lang = 'en';
    const own = [{ id: '1', question: 'Gift wrapping?', answer: 'Yes, within 1 hour, by card.' }];
    const text = faqText(<FAQClient storeFaqs={own} />);
    expect(text).toContain('Yes, within 1 hour, by card.');
    expect(text).not.toContain('How do I place an order?');
  });
});

describe('contact page', () => {
  it('shows only the details the owner filled in', () => {
    s.lang = 'ar';
    s.store = { name: 'S', settings: {}, email: null, phone: '010 0000 0000', address: null };
    const { container } = render(<ContactClient />);
    expect(container.textContent).not.toContain('غير متوفر');
    expect(screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent)).toEqual([
      'الموبايل',
    ]);
  });
});

describe('returns and shipping pages', () => {
  const src = (p: string) => readFileSync(join(__dirname, p), 'utf8');

  it('promise no label, no drop-off point and no email to everyone', () => {
    expect(src('returns/ReturnsClient.tsx')).not.toMatch(
      /prepaid|ملصق|authorized shipping|شحن معتمد/
    );
    expect(src('shipping/ShippingClient.tsx')).not.toMatch(/you'll receive an email|هيوصلك إيميل/);
  });

  it('the returns page speaks Egyptian outside the statutory paragraph (no «لتكون مؤهلاً», «كيفية», «سنقوم»)', () => {
    const arabicOnly = src('returns/ReturnsClient.tsx').replace(
      /'وفقاً لقانون حماية المستهلك[^']*'/,
      ''
    );
    expect(arabicOnly).not.toMatch(
      /لتكون مؤهلاً|كيفية إرجاع|سنقوم|قم بتغليف|سيتم إرجاع المبلغ|أهلية الإرجاع|معلومات الاسترداد/
    );
    expect(arabicOnly).toContain('عشان ينفع ترجّع، لازم المنتج يكون:');
    expect(arabicOnly).toContain('إزاي ترجّع منتج');
  });

  it('the paragraph on the 14-day right is word for word the same', () => {
    expect(src('returns/ReturnsClient.tsx')).toContain(
      "'وفقاً لقانون حماية المستهلك المصري (رقم 181 لسنة 2018) يحق لك إرجاع المنتج أو استبداله خلال 14 يوماً من استلامه دون إبداء سبب. ولا ينطبق ذلك على المنتجات التي لا يمكن إرجاعها بطبيعتها أو بسبب عبوتها، والسلع سريعة التلف، والمنتجات التي غيّرتها، والمنتجات المصنوعة حسب الطلب، والكتب والصحف والبرامج.'"
    );
  });
});
