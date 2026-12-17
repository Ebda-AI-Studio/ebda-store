// @vitest-environment jsdom
/**
 * #1524 review follow-up: when a refresh finds nothing new, the toast says WHERE the payment / refund stands, in words
 * ("the refund is still pending review"), not only that nothing changed.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';

const notify = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/lib/api', () => api);
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES.ar, locale: 'ar' }),
}));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ notify }) }));

import { RefreshPaymentButton } from './RefreshPaymentButton';
import { RefreshRefundStatusButton } from './RefreshRefundStatusButton';

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const A = MESSAGES.ar.detail.actions;
const toast = async (Button: unknown, data: object) => {
  api.apiPost.mockResolvedValue({ data, error: null });
  const C = Button as (p: Record<string, unknown>) => JSX.Element;
  render(<C storeId="s1" orderId="o1" onRefreshed={() => undefined} />);
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  return String(notify.mock.calls[0][0]);
};

it.each([
  ['paid', A.paymentNoChange.paid],
  ['failed', A.paymentNoChange.failed],
  ['pending', A.paymentNoChange.pending],
  ['unpaid', A.paymentNoChange.pending],
])('payment unchanged, now %s: says so in words', async (paymentStatus, words) => {
  expect(words).toBeTruthy();
  expect(
    await toast(RefreshPaymentButton, { providerStatus: 'X', paymentStatus, statusChanged: false })
  ).toBe(words);
});

it.each([
  ['completed', A.refundNoChange.completed],
  ['failed', A.refundNoChange.failed],
  ['pending', A.refundNoChange.pending],
])('refund unchanged, now %s: says so in words', async (refundStatus, words) => {
  expect(words).toBeTruthy();
  expect(await toast(RefreshRefundStatusButton, { refundStatus, statusChanged: false })).toBe(
    words
  );
});

it('the three states read differently, in both languages', () => {
  for (const L of [MESSAGES.ar, MESSAGES.en]) {
    const a = L.detail.actions;
    expect(new Set(Object.values(a.paymentNoChange)).size).toBe(5);
    expect(new Set(Object.values(a.refundNoChange)).size).toBe(3);
  }
});

// The order's OWN state decides the sentence, never the provider's word for it (an underpaid order is not paid).
it.each([
  [
    'underpaid: provider says paid, less arrived',
    {
      providerStatus: 'completed',
      paymentStatus: 'paid',
      orderPaymentStatus: 'unpaid',
      paymentHeld: true,
    },
    A.paymentNoChange.underpaid,
  ],
  [
    'expired on a failed order',
    {
      providerStatus: 'expired',
      paymentStatus: 'expired',
      orderPaymentStatus: 'failed',
      paymentHeld: false,
    },
    A.paymentNoChange.ended,
  ],
  [
    'cancelled on a failed order',
    {
      providerStatus: 'cancelled',
      paymentStatus: 'cancelled',
      orderPaymentStatus: 'failed',
      paymentHeld: false,
    },
    A.paymentNoChange.ended,
  ],
  [
    'declined on a failed order',
    {
      providerStatus: 'failed',
      paymentStatus: 'failed',
      orderPaymentStatus: 'failed',
      paymentHeld: false,
    },
    A.paymentNoChange.failed,
  ],
  [
    'still waiting',
    {
      providerStatus: 'pending',
      paymentStatus: 'pending',
      orderPaymentStatus: 'unpaid',
      paymentHeld: false,
    },
    A.paymentNoChange.pending,
  ],
])('payment unchanged, %s', async (_name, data, words) => {
  expect(await toast(RefreshPaymentButton, { ...data, statusChanged: false })).toBe(words);
});

it('the five payment sentences read differently, in both languages, and the underpaid one says do not ship', () => {
  for (const L of [MESSAGES.ar, MESSAGES.en]) {
    expect(new Set(Object.values(L.detail.actions.paymentNoChange)).size).toBe(5);
  }
  expect(MESSAGES.en.detail.actions.paymentNoChange.underpaid).toMatch(/do not ship/i);
});
