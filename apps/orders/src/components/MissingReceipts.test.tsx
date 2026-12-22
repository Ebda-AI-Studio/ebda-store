// @vitest-environment jsdom
/** Row 713, the orders app: which paid orders have no receipt, and the retry. Unknown says it could not check, never a 0. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';

const h = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  notify: vi.fn(),
  locale: 'en' as 'en' | 'ar',
}));
vi.mock('@/lib/api', () => ({ apiGet: h.apiGet, apiPost: h.apiPost }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ notify: h.notify }) }));
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES[h.locale], locale: h.locale }),
}));

import { MissingReceipts } from './MissingReceipts';

const order = (id: string, canRetry: boolean) => ({
  id,
  orderNumber: `EB-${id}`,
  total: 25000,
  paidAt: Date.UTC(2026, 10, 20),
  canRetry,
});
const view = (pageReady = true) => (
  <MissingReceipts storeId="s1" canRetry pageReady={pageReady} refreshKey={0} />
);
const show = () => render(view());

beforeEach(() => {
  h.locale = 'en';
  h.notify.mockReset();
  h.apiPost.mockReset().mockResolvedValue({ data: { issued: 1, failed: 0 }, error: null });
  h.apiGet.mockReset().mockResolvedValue({
    data: {
      retryWindowDays: 30,
      total: 2,
      retryable: 1,
      orders: [order('1001', true), order('1002', false)],
    },
    error: null,
  });
});
afterEach(() => cleanup());

describe('MissingReceipts (orders app)', () => {
  it.each(['en', 'ar'] as const)(
    '%s: the count, the orders, only the old one marked',
    async locale => {
      h.locale = locale;
      const t = MESSAGES[locale].missingReceipts;
      show();
      expect(await screen.findByText(t.title.replace('{count}', '2'))).toBeTruthy();
      const rows = screen.getAllByRole('listitem', { hidden: true });
      expect(rows.map(r => r.textContent?.includes(t.tooOld))).toEqual([false, true]);
      expect(document.body.textContent).not.toMatch(/\{\w+\}/);
    }
  );

  it('asks only once the order list has answered, and not again when that list reloads', async () => {
    const { rerender } = render(view(false));
    await Promise.resolve();
    expect(h.apiGet).not.toHaveBeenCalled();
    rerender(view(true));
    await screen.findByText('Paid orders without a receipt: 2');
    rerender(view(false));
    rerender(view(true));
    await Promise.resolve();
    expect(h.apiGet).toHaveBeenCalledTimes(1);
  });

  it('an order out of reach: the sentence says what the merchant can do', async () => {
    show();
    await screen.findByText('Paid orders without a receipt: 2');
    expect(screen.getByTestId('missing-receipts').textContent).toContain('send the order number');
  });

  it('none missing: renders nothing', async () => {
    h.apiGet.mockResolvedValue({
      data: { retryWindowDays: 30, total: 0, retryable: 0, orders: [] },
      error: null,
    });
    const { container } = show();
    await waitFor(() => expect(h.apiGet).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  // Row 4067: unknown is not "none missing".
  const unknown = {
    'a failed read': () => h.apiGet.mockResolvedValueOnce({ data: null, error: { status: 500 } }),
    'a request that throws': () => h.apiGet.mockRejectedValueOnce(new Error('offline')),
    'an answer without a count': () =>
      h.apiGet.mockResolvedValueOnce({ data: { retryWindowDays: 30 }, error: null }),
  };
  it.each(Object.keys(unknown) as Array<keyof typeof unknown>)(
    '%s: says so, and Retry reads again',
    async name => {
      unknown[name]();
      show();
      expect(await screen.findByText(MESSAGES.en.missingReceipts.loadFailed)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: MESSAGES.en.orders.retry }));
      expect(await screen.findByText('Paid orders without a receipt: 2')).toBeTruthy();
      expect(screen.queryByText(MESSAGES.en.missingReceipts.loadFailed)).toBeNull();
      expect(h.apiGet).toHaveBeenCalledTimes(2);
    }
  );

  it('ar: the failed read is said in Arabic', async () => {
    h.locale = 'ar';
    h.apiGet.mockResolvedValue({ data: null, error: { status: 500 } });
    show();
    expect(await screen.findByText('معرفناش نشوف لو فيه طلبات مدفوعة من غير إيصال.')).toBeTruthy();
    expect(screen.getByRole('button', { name: MESSAGES.ar.orders.retry })).toBeTruthy();
  });

  it('Retry is busy while it reads, and ready again when that read fails too', async () => {
    h.apiGet.mockResolvedValue({ data: null, error: { status: 500 } });
    show();
    const button = (await screen.findByRole('button', {
      name: MESSAGES.en.orders.retry,
    })) as HTMLButtonElement;
    let answer: (value: unknown) => void = () => {};
    h.apiGet.mockReturnValue(new Promise(resolve => (answer = resolve)));
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(h.apiGet).toHaveBeenCalledTimes(2);
    answer({ data: null, error: { status: 500 } });
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it('retry: one call for two taps, then the result and a fresh list', async () => {
    show();
    const button = await screen.findByRole('button', { name: 'Try again now' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith('Receipts issued: 1', 'success'));
    expect(h.apiPost).toHaveBeenCalledTimes(1);
    expect(h.apiGet).toHaveBeenCalledTimes(2);
  });

  it('a receipt that fails again is an error, never a success', async () => {
    h.apiPost.mockResolvedValue({ data: { issued: 0, failed: 1 }, error: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again now' }));
    await waitFor(() =>
      expect(h.notify).toHaveBeenCalledWith(
        expect.stringContaining('Receipts still not issued: 1.'),
        'error'
      )
    );
  });
});
