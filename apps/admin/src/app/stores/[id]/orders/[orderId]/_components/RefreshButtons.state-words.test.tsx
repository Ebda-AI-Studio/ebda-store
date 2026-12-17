// @vitest-environment jsdom
/**
 * #1524 review follow-up: a refresh that finds nothing new says where the payment / refund stands, in words, not the
 * provider's code.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost, toast, t } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  t: (k: string) => k,
}));
vi.mock('../../../../../../lib/api', () => ({ apiPost }));
vi.mock('@/i18n/useT', () => ({ useT: () => t }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => toast,
}));

import { RefreshPaymentButton } from './RefreshPaymentButton';
import { RefreshRefundStatusButton } from './RefreshRefundStatusButton';

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const said = async (Button: unknown, data: object) => {
  apiPost.mockResolvedValue({ data, error: null });
  const C = Button as (p: Record<string, unknown>) => JSX.Element;
  render(<C storeId="s1" orderId="o1" />);
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  return toast.success.mock.calls[0]!;
};

it.each([
  ['paid', 'toastNoChangePaid'],
  ['failed', 'toastNoChangeFailed'],
  ['pending', 'toastNoChangePending'],
  ['unpaid', 'toastNoChangePending'],
])('payment unchanged, now %s: %s', async (paymentStatus, key) => {
  const args = await said(RefreshPaymentButton, {
    providerStatus: 'AWAITING_3DS',
    paymentStatus,
    statusChanged: false,
  });
  expect(args).toEqual([key]); // a sentence of its own, with no raw provider code in it
});

it.each([
  ['completed', 'toastNoChangeCompleted'],
  ['failed', 'toastNoChangeFailed'],
  ['pending', 'toastNoChangePending'],
])('refund unchanged, now %s: %s', async (refundStatus, key) => {
  const args = await said(RefreshRefundStatusButton, { refundStatus, statusChanged: false });
  expect(args).toEqual([key]);
});
