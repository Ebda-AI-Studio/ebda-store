// @vitest-environment jsdom
/** REFUND-FIXES-1222 (1): the staff app's card refund window takes an amount, capped at what is left. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';

const { apiGet, apiRequest } = vi.hoisted(() => ({ apiGet: vi.fn(), apiRequest: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiGet, apiRequest }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ notify: vi.fn() }) }));
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES.en, locale: 'en' }),
}));

import { RefundButton } from './RefundButton';

const ta = MESSAGES.en.detail.actions;

async function openWindow() {
  apiGet.mockResolvedValue({ data: { quote: { refundable: 5000 } }, error: null });
  apiRequest.mockResolvedValue({ data: { refundAmount: 2000, provider: 'paymob' }, error: null });
  render(<RefundButton storeId="s" orderId="o" orderNumber="EB-1" total={5000} />);
  fireEvent.click(screen.getByText(ta.refundViaProvider));
  return (await screen.findByTestId('refund-amount')) as HTMLInputElement;
}

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

describe('staff card refund amount', () => {
  it('untouched is the whole refund as before', async () => {
    expect((await openWindow()).value).toBe('50.00');
    fireEvent.click(screen.getByText(ta.refundNow));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(apiRequest.mock.calls[0]![0]).toContain('/refund-via-provider');
  });

  it('a lowered figure sends only that', async () => {
    fireEvent.change(await openWindow(), { target: { value: '20' } });
    fireEvent.click(screen.getByText(ta.refundNow));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    const [url, init] = apiRequest.mock.calls[0]!;
    expect(url).toContain('/partial-refund');
    expect(JSON.parse(init.body)).toMatchObject({
      items: [],
      amount: 2000,
      refundMethod: 'original_payment',
    });
  });

  it('more than what is left cannot be sent', async () => {
    fireEvent.change(await openWindow(), { target: { value: '60' } });
    expect((screen.getByText(ta.refundNow) as HTMLButtonElement).disabled).toBe(true);
  });
});
