// @vitest-environment jsdom
/**
 * B2.1: six steps in one fixed order, the same header on every step ("Step n of 6" + a 6-segment bar), the same footer,
 * and the titles / subtitles / primaries of the brief, in both languages, from the REAL message files.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '../../../i18n/messages/ar.json';
import en from '../../../i18n/messages/en.json';
import { StepFrame } from './StepFrame';
import { STEP_ORDER, type StepKey } from './types';

afterEach(cleanup);

const COPY = {
  ar: {
    store: ['سمّي متجرك', 'الاسم اللي عملاءك هيشوفوه، واللينك اللي هيدخلوا منه.'],
    template: ['اختار شكل متجرك', 'اختار الأقرب لشغلك. تقدر تغيّره أي وقت.'],
    product: ['ضيف أول منتج', 'منتج واحد يكفي دلوقتي. كمّل الباقي بعدين.'],
    payment: ['عملاءك هيدفعوا إزاي؟', 'ابدأ بالدفع عند الاستلام، وضيف إنستاباي لو عندك.'],
    plan: ['اختار باقتك', '14 يوم ببلاش. مش هنخصم منك حاجة النهارده.'],
    live: ['متجرك جاهز', 'راجع الأربع حاجات دي وانشر.'],
    stepOf: (n: number) => `خطوة ${n} من 6`,
    next: 'كمّل',
    back: 'رجوع',
    publish: 'انشر متجري',
    later: 'هضيف بعدين',
  },
  en: {
    store: ['Name your store', 'The name customers see, and the link they open.'],
    template: [
      "Choose your store's look",
      'Pick the closest to your business. You can change it any time.',
    ],
    product: ['Add your first product', 'One product is enough for now. Add the rest later.'],
    payment: [
      'How will your customers pay?',
      'Start with cash on delivery, and add InstaPay if you have it.',
    ],
    plan: ['Choose your plan', '14 days free. Nothing is charged today.'],
    live: ['Your store is ready', 'Check these four things and publish.'],
    stepOf: (n: number) => `Step ${n} of 6`,
    next: 'Continue',
    back: 'Back',
    publish: 'Publish my store',
    later: "I'll add it later",
  },
} as const;

function renderStep(locale: 'ar' | 'en', step: StepKey, onBack?: () => void) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'ar' ? ar : en}
      timeZone="Africa/Cairo"
    >
      <StepFrame step={step} onBack={onBack} primary={{}}>
        <p>body</p>
      </StepFrame>
    </NextIntlClientProvider>
  );
}

describe('onboarding step frame', () => {
  it('has exactly six steps in the brief order: store, look, product, payment, plan(+billing), launch', () => {
    expect(STEP_ORDER).toEqual(['store', 'template', 'product', 'payment', 'plan', 'live']);
    expect(STEP_ORDER as readonly string[]).not.toContain('billing');
  });

  for (const locale of ['ar', 'en'] as const) {
    for (const [i, step] of STEP_ORDER.entries()) {
      it(`${locale} ${step}: header "step ${i + 1} of 6", 6-segment bar, title, subtitle, primary`, () => {
        const c = COPY[locale];
        renderStep(locale, step, i === 0 ? undefined : vi.fn());
        expect(screen.getByText(c.stepOf(i + 1))).toBeTruthy();
        const bar = screen.getByRole('progressbar');
        expect(bar.getAttribute('aria-valuenow')).toBe(String(i + 1));
        const segs = [...bar.querySelectorAll('[data-segment]')].map(e =>
          e.getAttribute('data-segment')
        );
        expect(segs).toHaveLength(6);
        expect(segs).toEqual(
          STEP_ORDER.map((_, j) => (j < i ? 'done' : j === i ? 'current' : 'todo'))
        );
        const [title, subtitle] = c[step];
        expect(screen.getByRole('heading', { name: title })).toBeTruthy();
        expect(screen.getByText(subtitle)).toBeTruthy();
        expect(screen.getByRole('button', { name: c.next })).toBeTruthy();
        // Back is hidden on step 1 only.
        expect(!!screen.queryByRole('button', { name: c.back })).toBe(i !== 0);
      });
    }
    it(`${locale}: the launch primary and the product "later" are the brief strings`, () => {
      const c = COPY[locale];
      const m = (locale === 'ar' ? ar : en).onboarding.flow;
      expect(m.live.publish).toBe(c.publish);
      expect(m.product.later).toBe(c.later);
    });
  }

  it('the footer is the same on every step: fixed 56 px + safe area on phones, back start / primary end', () => {
    renderStep('en', 'payment', vi.fn());
    const footer = screen.getByTestId('step-footer');
    expect(footer.className).toContain('fixed');
    expect(footer.className).toContain('h-14');
    expect(footer.className).toContain('pb-[env(safe-area-inset-bottom)]');
    expect(footer.className).toContain('border-t');
    expect(footer.className).toContain('sm:static');
    const buttons = footer.querySelectorAll('button');
    expect(buttons[0]!.textContent).toBe('Back');
    expect(buttons[buttons.length - 1]!.textContent).toBe('Continue');
  });

  it('Back fires onBack and the primary fires its handler', () => {
    const onBack = vi.fn();
    const onClick = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="Africa/Cairo">
        <StepFrame step="template" onBack={onBack} primary={{ onClick }}>
          <p>body</p>
        </StepFrame>
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('billing and customer payments cannot be confused: different titles, in both languages', () => {
    for (const m of [ar, en]) {
      const f = m.onboarding.flow;
      expect(f.billing.title).not.toBe(f.payment.title);
    }
    expect(ar.onboarding.flow.billing.title).toBe('اشتراكك في ابدأ ستور');
    expect(ar.onboarding.flow.billing.subtitle).toBe(
      'ده اشتراكك إنت في ابدأ ستور، مش طريقة دفع عملاءك.'
    );
    expect(en.onboarding.flow.billing.title).toBe('Your Ebda Store subscription');
    expect(en.onboarding.flow.billing.subtitle).toBe(
      'This is your own subscription, not how your customers pay.'
    );
  });
});
