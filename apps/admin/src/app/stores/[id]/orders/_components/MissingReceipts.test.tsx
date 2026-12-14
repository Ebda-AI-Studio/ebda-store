// @vitest-environment jsdom
/**
 * Row 713, the admin order list: which paid orders have no receipt, and the retry. Real en + ar catalogue strings. An unknown
 * state (no number in the answer, or a failed read) renders nothing, never a 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/i18n/messages/en.json';
import ar from '@/i18n/messages/ar.json';

const h = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ apiGet: h.apiGet, apiPost: h.apiPost }));
vi.mock('@ebda/ui', async orig => ({
  ...(await orig<object>()),
  useToast: () => ({ success: h.success, error: h.error }),
}));

import { MissingReceipts } from './MissingReceipts';

const order = (id: string, canRetry: boolean) => ({
  id,
  orderNumber: `EB-${id}`,
  total: 25000,
  paidAt: Date.UTC(2026, 10, 20),
  canRetry,
});
const two = {
  retryWindowDays: 30,
  total: 2,
  retryable: 1,
  orders: [order('1001', true), order('1002', false)],
};
const view = (locale: 'en' | 'ar' = 'en', canRetry = true, pageReady = true) => (
  <NextIntlClientProvider
    locale={locale}
    messages={locale === 'en' ? en : ar}
    timeZone="Africa/Cairo"
  >
    <MissingReceipts storeId="s1" canRetry={canRetry} pageReady={pageReady} refreshKey={0} />
  </NextIntlClientProvider>
);
const show = (locale: 'en' | 'ar' = 'en', canRetry = true) => render(view(locale, canRetry));

beforeEach(() => {
  h.apiGet.mockReset().mockResolvedValue({ data: two, error: null });
  h.apiPost.mockReset().mockResolvedValue({ data: { issued: 1, failed: 0 }, error: null });
  h.success.mockReset();
  h.error.mockReset();
});
afterEach(() => cleanup());

describe('MissingReceipts (admin)', () => {
  it.each([
    ['en', 'Paid orders without a receipt: 2', 'Too old for a retry'],
    ['ar', 'طلبات مدفوعة من غير إيصال: 2', 'قديم على إعادة المحاولة'],
  ] as const)(
    '%s: the count, the orders, and only the old one is marked',
    async (l, title, tooOld) => {
      show(l);
      expect(await screen.findByText(title)).toBeTruthy();
      const rows = screen.getAllByRole('listitem', { hidden: true });
      expect(rows.map(r => r.textContent?.includes(tooOld))).toEqual([false, true]);
      expect(screen.getByTestId('missing-receipts').textContent).toContain('30');
    }
  );

  it.each([
    ['no number in the answer', { data: { retryWindowDays: 30 }, error: null }],
    ['a failed read', { data: null, error: { message: 'x' } }],
    ['none', { data: { retryWindowDays: 30, total: 0, retryable: 0, orders: [] }, error: null }],
  ])('%s: renders nothing', async (_n, answer) => {
    h.apiGet.mockResolvedValue(answer);
    const { container } = show();
    await waitFor(() => expect(h.apiGet).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  it('asks only once the order list has answered, and not again when that list reloads', async () => {
    const { rerender } = render(view('en', true, false));
    await Promise.resolve();
    expect(h.apiGet).not.toHaveBeenCalled();
    rerender(view('en', true, true));
    await screen.findByText('Paid orders without a receipt: 2');
    rerender(view('en', true, false));
    rerender(view('en', true, true));
    await Promise.resolve();
    expect(h.apiGet).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('missing-receipts')).toBeTruthy();
  });

  it('an order out of reach says what to do and offers the contact form; without one there is no such button', async () => {
    show();
    await screen.findByText('Paid orders without a receipt: 2');
    const contact = en.components.support.open;
    expect(screen.getByTestId('missing-receipts').textContent).toContain('send the order number');
    expect(screen.getByRole('button', { name: contact })).toBeTruthy();
    cleanup();
    h.apiGet.mockResolvedValue({
      data: { ...two, total: 1, orders: [order('1001', true)] },
      error: null,
    });
    show();
    await screen.findByText('Paid orders without a receipt: 1');
    expect(screen.queryByRole('button', { name: contact })).toBeNull();
  });

  it('retry: one call while it runs, says how many were issued, reads the list again', async () => {
    let finish: (v: unknown) => void = () => undefined;
    h.apiPost.mockReturnValue(new Promise(r => (finish = r)));
    show();
    const button = await screen.findByRole('button', { name: 'Try again now' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(h.apiPost).toHaveBeenCalledTimes(1);
    expect(h.apiPost.mock.calls[0][0]).toBe('/api/v1/stores/s1/orders/receipts/retry');
    finish({ data: { issued: 1, failed: 0 }, error: null });
    await waitFor(() => expect(h.success).toHaveBeenCalledWith('Receipts issued: 1'));
    expect(h.apiGet).toHaveBeenCalledTimes(2);
  });

  it('a receipt that fails again is reported as not issued, never as a success', async () => {
    h.apiPost.mockResolvedValue({ data: { issued: 0, failed: 1 }, error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again now' }));
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith(
        'Receipts still not issued: 1.',
        expect.stringContaining('every hour')
      )
    );
    expect(h.success).not.toHaveBeenCalled();
  });

  it('no retry button when every order is out of reach, or for a viewer who may not retry', async () => {
    h.apiGet.mockResolvedValue({
      data: { ...two, total: 1, retryable: 0, orders: [order('1002', false)] },
      error: null,
    });
    show();
    await screen.findByText('Paid orders without a receipt: 1');
    expect(screen.queryByRole('button', { name: 'Try again now' })).toBeNull();
    expect(screen.getByTestId('missing-receipts').textContent).not.toContain('every hour');
    cleanup();
    h.apiGet.mockResolvedValue({ data: two, error: null });
    show('en', false);
    await screen.findByText('Paid orders without a receipt: 2');
    expect(screen.queryByRole('button', { name: 'Try again now' })).toBeNull();
  });
});
