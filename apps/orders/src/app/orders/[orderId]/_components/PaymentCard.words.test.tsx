// @vitest-environment jsdom
/**
 * The payment card names how the money comes in with words, never the stored code (row 4043), and keeps showing the shopper's
 * InstaPay transfer reference after the order is confirmed (row 4138).
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';

const lang = vi.hoisted(() => ({ locale: 'ar' as 'ar' | 'en' }));
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES[lang.locale], locale: lang.locale }),
}));

import { PaymentCard } from './PaymentCard';

afterEach(cleanup);

const order = (provider: string, method: string | null, extra: Record<string, unknown> = {}) =>
  ({
    status: 'confirmed',
    paymentStatus: 'pending',
    total: 16_000,
    currency: 'EGP',
    payments: [{ id: 'p1', provider, method, status: 'pending' }],
    ...extra,
  }) as never;

it.each([
  ['ar', 'cod', 'cod', 'الدفع عند الاستلام'],
  ['en', 'cod', null, 'Cash on delivery'],
  ['ar', 'paymob', 'card', 'باي موب (بطاقة)'],
  ['en', 'instapay', 'instapay', 'InstaPay'],
] as const)('%s: %s / %s reads as words', (locale, provider, method, words) => {
  lang.locale = locale;
  render(<PaymentCard order={order(provider, method)} />);
  expect(screen.getByText(words)).toBeTruthy();
});

const reference = (status: string, customerReference: string | null) =>
  order('instapay', 'instapay', { status, instapay: { customerReference } });

it.each(['awaiting_payment_confirmation', 'confirmed', 'delivered'])(
  'the transfer reference is shown while the order is %s',
  status => {
    lang.locale = 'en';
    render(<PaymentCard order={reference(status, '50231984477')} />);
    expect(screen.getByText('50231984477')).toBeTruthy();
    expect(screen.getByText(MESSAGES.en.instapay.reference)).toBeTruthy();
  }
);

it('a confirmed order with no reference says nothing about one', () => {
  lang.locale = 'en';
  render(<PaymentCard order={reference('confirmed', null)} />);
  expect(screen.queryByText(MESSAGES.en.instapay.reference)).toBeNull();
  expect(screen.queryByText(MESSAGES.en.instapay.waiting)).toBeNull();
});
