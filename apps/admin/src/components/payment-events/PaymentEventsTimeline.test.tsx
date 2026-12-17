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
  // a DECLINED attempt: the message carries a paid amount, the event's own record says failed
  ev(
    'e1',
    'webhook',
    { webhookEvent: 'TRANSACTION', paidAmount: 10000, paidCurrency: 'EGP' },
    { fromStatus: 'pending', toStatus: 'failed' }
  ),
  // an applied payment (old shape: no outcome key)
  ev(
    'e2',
    'webhook',
    { webhookEvent: 'TRANSACTION', paidAmount: 10000, paidCurrency: 'EGP' },
    { fromStatus: 'pending', toStatus: 'completed' }
  ),
  // packages/repo/src/do/payments.ts:704
  ev('e3', 'refund_completed', {
    claimId: 'claim-1',
    refundId: 'rf-1',
    providerStatus: 'completed',
  }),
  // a held payment in another currency
  ev('e4', 'reconciliation', {
    reason: 'paid_currency_mismatch',
    expectedFils: 10000,
    expectedCurrency: 'EGP',
    paidAmountFils: 5000,
    paidCurrency: 'USD',
  }),
  // an unknown code
  ev('e5', 'brand_new_event', { extraFact: 'zz-42' }),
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
  await screen.findAllByText(locale === 'ar' ? /محاولة الدفع دي ماتمّتش/ : /did not go through/);
  return view.container;
};

it('English: a declined attempt is not "paid", an executed refund is not "Paid", amounts name their kind, technical details are closed', async () => {
  const page = await open('en');
  const text = page.textContent ?? '';
  expect(text).toContain('This payment attempt did not go through');
  expect(text).toContain('Payment received and recorded'); // only the event whose own record says completed
  expect(text.match(/Payment received and recorded/g)).toHaveLength(1);
  expect(text).toContain('Amount in the message: 100.00 EGP');
  expect(text).toContain('The provider accepted the refund request');
  expect(text).toContain('Expected amount: 100.00 EGP');
  expect(text).toContain('Amount in the message: 50.00 USD');
  expect(text).toContain('Amount requested: 75.00');
  expect(text).toContain('customer changed their mind');
  expect(text).toContain('Not confirmed. Check the order status');
  // the technical block exists for the ids and the unknown code, and is closed
  const blocks = [...page.querySelectorAll('details')];
  expect(blocks.length).toBeGreaterThan(0);
  for (const d of blocks) expect(d.hasAttribute('open')).toBe(false);
  expect(text).toContain('extraFact: zz-42');
  expect(text).toContain('claimId: claim-1');
  // the old English fragments never come back
  expect(text).not.toMatch(/\(completed\)|webhook received|eventTypes/);
});

it('Arabic: the same page, one register, no English sentence of ours', async () => {
  const page = await open('ar');
  const text = page.textContent ?? '';
  expect(text).toContain('محاولة الدفع دي ماتمّتش');
  expect(text).toContain('المبلغ في الرسالة: 100.00 EGP');
  expect(text).toContain('المزوّد قبل طلب الاسترداد');
  expect(text).toContain('المبلغ المتوقع: 100.00 EGP');
  expect(text).toContain('مش متأكد. راجع حالة الطلب');
  expect(text).not.toMatch(
    /did not go through|The provider accepted|Expected amount|Amount in the message|Not confirmed/
  );
});
