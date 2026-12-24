// @vitest-environment jsdom
/**
 * A phone order marked paid shows how the money came in. With the REAL message files: the card once asked for the words in the
 * wrong namespace and printed `orders.detail.confirm.paidBankTransfer` to the merchant, which a mocked translator cannot see.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '../../../../../../i18n/messages/ar.json';
import en from '../../../../../../i18n/messages/en.json';
import type { OrderDetail } from './types';

vi.mock('../../../../../../components/payment-events/PaymentEventsTimeline', () => ({
  PaymentEventsTimeline: () => null,
}));

import { PaymentCard } from './PaymentCard';

afterEach(cleanup);

describe('PaymentCard: how a phone order was paid, with the real messages', () => {
  it.each([
    ['ar', 'cod', 'cash', 'كاش'],
    ['ar', 'cod', 'bank_transfer', 'تحويل بنكي'],
    ['ar', 'instapay', 'instapay', 'إنستاباي'],
    ['en', 'cod', 'cash', 'Cash'],
    ['en', 'cod', 'bank_transfer', 'Bank transfer'],
    ['en', 'instapay', 'instapay', 'InstaPay'],
  ] as const)('%s: %s, %s reads "%s"', (locale, provider, method, words) => {
    const missing: string[] = [];
    const order = {
      status: 'delivered',
      paymentStatus: 'paid',
      total: 16_000,
      currency: 'EGP',
      payments: [{ id: 'p1', provider, method, status: 'completed' }],
    } as unknown as OrderDetail;
    render(
      <NextIntlClientProvider
        locale={locale}
        messages={locale === 'ar' ? ar : en}
        onError={e => missing.push(e.message)}
        timeZone="Africa/Cairo"
      >
        <PaymentCard order={order} />
      </NextIntlClientProvider>
    );
    expect(screen.getByText(words)).toBeTruthy();
    expect(missing).toEqual([]);
  });
});
