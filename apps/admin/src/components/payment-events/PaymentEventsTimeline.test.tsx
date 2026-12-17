// @vitest-environment jsdom
/**
 * The payment-events timeline RENDERED against the real admin API client (only `fetch` is faked), with the details the writers
 * really store (packages/repo/src/do/payments.ts, apps/api/src/routes/order.routes.ts). What a merchant reads is the page, not the
 * source text: a refund that was executed never reads "Paid", a failed one is a warning, and no recorded detail is lost.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import ar from '../../i18n/messages/ar.json';
import en from '../../i18n/messages/en.json';
import { PaymentEventsTimeline } from './PaymentEventsTimeline';

const store = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
};
const reply = (body: unknown) => {
  const text = JSON.stringify(body);
  return {
    status: 200,
    ok: true,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => JSON.parse(text),
    text: async () => text,
    clone() {
      return this;
    },
  } as unknown as Response;
};
const ev = (
  id: string,
  eventType: string,
  details: unknown,
  extra: Record<string, unknown> = {}
) => ({
  id,
  eventType,
  fromStatus: null,
  toStatus: null,
  provider: 'paymob',
  details,
  triggeredByUserId: null,
  occurredAt: '2026-12-01T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...extra,
});

const EVENTS = [
  // packages/repo/src/do/payments.ts:704
  ev('e1', 'refund_completed', {
    claimId: 'claim-1',
    refundId: 'rf-1',
    providerStatus: 'completed',
  }),
  // apps/api/src/routes/order.routes.ts:1890
  ev('e2', 'reconciliation', {
    reason: 'manual_refund_status_refresh',
    providerStatus: 'completed',
    refundId: 'rf-1',
    refundedAmount: 5000,
  }),
  // a provider notice that a refund FAILED
  ev('e3', 'webhook', {
    flavour: 'refund',
    refundId: 'rf-2',
    refundStatus: 'failed',
    reportedAmount: 2500,
  }),
  // a paid-amount mismatch in another currency
  ev('e4', 'reconciliation', {
    reason: 'paid_currency_mismatch',
    expectedFils: 10000,
    expectedCurrency: 'EGP',
    paidAmountFils: 5000,
    paidCurrency: 'USD',
  }),
  // a code nobody wrote words for yet, with a detail nobody worded
  ev('e5', 'brand_new_event', { reason: 'some_new_reason', extraFact: 'zz-42' }),
  // a refund the staff typed a reason for
  ev('e6', 'refund_initiated', {
    claimId: 'claim-2',
    amount: 7500,
    reason: 'customer changed their mind',
  }),
];

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('localStorage', store());
  vi.stubGlobal('sessionStorage', store());
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ success: true, data: { events: EVENTS, total: EVENTS.length } }))
  );
});
afterEach(cleanup);

const open = async (locale: 'en' | 'ar') => {
  document.documentElement.lang = locale; // the page's language drives the payment words
  const view = render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'ar' ? ar : en}
      timeZone="Africa/Cairo"
    >
      <PaymentEventsTimeline paymentId="p1" userRole="store_admin" />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getAllByRole('button')[0]);
  await screen.findAllByText(locale === 'ar' ? /الاسترداد اتنفّذ/ : /The refund was completed/);
  return view.container.textContent ?? '';
};

it('English: an executed refund is refunded, never Paid; a failed one is a warning; nothing recorded is lost', async () => {
  const text = await open('en');
  expect(text).toContain('The refund was completed');
  expect(text).not.toMatch(/Provider status: Paid/);
  expect(text).toContain('Warning: the refund failed');
  expect(text).toContain('Reported by the provider: 25.00');
  expect(text).toContain('Expected: 100.00 EGP');
  expect(text).toContain('Paid: 50.00 USD');
  expect(text).toContain('Refunded so far: 50.00');
  expect(text).toContain('customer changed their mind');
  expect(text).toContain('Amount: 75.00');
  // the unknown code: the neutral sentence AND the code and the extra fact for staff
  expect(text).toContain('Payment update');
  expect(text).toContain(
    'Technical: event: brand_new_event · reason: some_new_reason · extraFact: zz-42'
  );
  // the ids the writers store are shown to staff too
  expect(text).toContain('claimId: claim-1');
  expect(text).toContain('refundId: rf-1');
});

it('Arabic: the same page in Arabic, with no English sentence of ours', async () => {
  const text = await open('ar');
  expect(text).toContain('الاسترداد اتنفّذ');
  expect(text).not.toMatch(/تم الدفع/);
  expect(text).toContain('تحذير: الاسترداد فشل');
  expect(text).toContain('المتوقع: 100.00 EGP');
  expect(text).toContain('اللي اتدفع: 50.00 USD');
  expect(text).toContain('للمتابعة الفنية: event: brand_new_event');
  expect(text).not.toMatch(/The refund|Warning|Provider status|Expected:|Refund notice/);
});
