// @vitest-environment jsdom
/**
 * REFUND-FIXES-1222 (1): the card refund window has an amount. Untouched it is today's whole refund; lowered it goes through the
 * part-refund door with that figure; above what is left it cannot be sent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiRequest } = vi.hoisted(() => ({ apiGet: vi.fn(), apiRequest: vi.fn() }));
vi.mock('../../../../../../lib/api', () => ({ apiGet, apiRequest }));
vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('./PortalModal', () => ({
  PortalModal: ({ children, isOpen }: { children: React.ReactNode; isOpen?: boolean }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));

import { RefundButton } from './RefundButton';

async function openWindow() {
  apiGet.mockResolvedValue({ data: { quote: { refundable: 5000, lines: [] } }, error: null });
  apiRequest.mockResolvedValue({ data: { refundAmount: 2000, provider: 'paymob' }, error: null });
  render(<RefundButton storeId="s" orderId="o" orderNumber="EB-1" total={5000} currency="EGP" />);
  fireEvent.click(screen.getByRole('button', { name: 'button' }));
  return (await screen.findByTestId('refund-amount')) as HTMLInputElement;
}

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

describe('the card refund window amount', () => {
  it('is filled with what is left, and untouched sends the ordinary whole refund', async () => {
    const box = await openWindow();
    expect(box.value).toBe('50.00');
    fireEvent.click(screen.getByText('refundNowButton'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(apiRequest.mock.calls[0]![0]).toContain('/refund-via-provider');
  });

  it('a lowered figure is sent as that part refund', async () => {
    fireEvent.change(await openWindow(), { target: { value: '20' } });
    fireEvent.click(screen.getByText('refundNowButton'));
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
    expect(
      (screen.getByText('refundNowButton').closest('button') as HTMLButtonElement).disabled
    ).toBe(true);
  });
});
