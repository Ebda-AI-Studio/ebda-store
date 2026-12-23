// @vitest-environment jsdom
/**
 * The orders app never prints a stored status code to a merchant: the status badge, and the toasts of "refresh payment status" and
 * "refresh refund status" (they put the gateway's / the order's raw code in the sentence: "Refund still pending (no change)").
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

import { StatusBadge } from '@/components/StatusBadge';
import { PaymentCard } from './PaymentCard';
import { RefreshPaymentButton } from './RefreshPaymentButton';
import { RefreshRefundStatusButton } from './RefreshRefundStatusButton';

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it('the status badge shows the merchant word, and a neutral word (never blank, never the code) for a status with no words', () => {
  const { container, rerender } = render(<StatusBadge status="cancelled" />);
  expect(container.textContent).toBe(MESSAGES.ar.status.cancelled);
  rerender(<StatusBadge status="mystery_state" />);
  expect(container.textContent).toBe(MESSAGES.ar.statusOther);
});

it.each([
  [
    'payment, changed',
    RefreshPaymentButton,
    { providerStatus: 'SUCCESSFUL', paymentStatus: 'paid', statusChanged: true },
  ],
  [
    'payment, unchanged',
    RefreshPaymentButton,
    { providerStatus: 'AWAITING_3DS', paymentStatus: 'pending', statusChanged: false },
  ],
  [
    'refund, unchanged',
    RefreshRefundStatusButton,
    { refundStatus: 'pending', statusChanged: false },
  ],
] as const)('the %s toast never carries a raw code', async (_n, Button, data) => {
  api.apiPost.mockResolvedValue({ data, error: null });
  const C = Button as unknown as (p: Record<string, unknown>) => JSX.Element;
  render(<C storeId="s1" orderId="o1" onRefreshed={() => undefined} />);
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(notify).toHaveBeenCalled());
  const text = String(notify.mock.calls[0][0]);
  expect(text).not.toMatch(/SUCCESSFUL|AWAITING_3DS|\bpaid\b|\bpending\b|\{status\}/);
});

it.each([
  ['cod', 'cash', MESSAGES.ar.detail.actions.paidCash],
  ['cod', 'bank_transfer', MESSAGES.ar.detail.actions.paidBankTransfer],
  ['instapay', 'instapay', MESSAGES.ar.detail.actions.paidInstapay],
])('the payment card names how the money came in: %s, %s', (provider, method, words) => {
  const order = {
    status: 'delivered',
    paymentStatus: 'paid',
    total: 16_000,
    currency: 'EGP',
    payments: [{ id: 'p1', provider, method, status: 'completed' }],
  };
  render(<PaymentCard order={order as never} />);
  expect(screen.getByText(words)).toBeTruthy();
});
