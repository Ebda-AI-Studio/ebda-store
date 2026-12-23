// @vitest-environment jsdom
/**
 * REFUND-FIXES-1222 (1): the by-hand refund window has an amount. Untouched it records the whole refund as before; lowered it records
 * that figure only, through the part-refund door, and never changes the order's status.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiRequest } = vi.hoisted(() => ({ apiGet: vi.fn(), apiRequest: vi.fn() }));
vi.mock('../lib/api', () => ({ apiGet, apiRequest }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@ebda/ui', () => ({
  Modal: ({ children, isOpen }: { children: React.ReactNode; isOpen?: boolean }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));

import { ManualRefundModal } from './ManualRefundModal';

async function openWindow(onConfirm: () => Promise<string | null>) {
  apiGet.mockResolvedValue({ data: { quote: { refundable: 12000, lines: [] } }, error: null });
  apiRequest.mockResolvedValue({ data: { refundAmount: 2000 }, error: null });
  render(
    <ManualRefundModal
      open
      orderStatus="delivered"
      storeId="s"
      orderId="o"
      currency="EGP"
      onConfirm={onConfirm}
      onClose={() => {}}
    />
  );
  return (await screen.findByTestId('refund-amount')) as HTMLInputElement;
}

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

describe('the by-hand refund window amount', () => {
  it('untouched records the whole refund as before', async () => {
    const onConfirm = vi.fn().mockResolvedValue(null);
    expect((await openWindow(onConfirm)).value).toBe('120.00');
    fireEvent.click(screen.getByText('confirm'));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('a lowered figure records only that, and leaves the status alone', async () => {
    const onConfirm = vi.fn().mockResolvedValue(null);
    fireEvent.change(await openWindow(onConfirm), { target: { value: '20' } });
    // nothing is recorded before the figure is ticked
    fireEvent.click(screen.getByText('confirm'));
    expect(apiRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('refund-confirm'));
    fireEvent.change(screen.getByTestId('refund-amount'), { target: { value: '21' } });
    expect((screen.getByTestId('refund-confirm') as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByTestId('refund-amount'), { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('refund-confirm'));
    fireEvent.click(screen.getByText('confirm'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    const [url, init] = apiRequest.mock.calls[0]!;
    expect(url).toContain('/partial-refund');
    expect(JSON.parse(init.body)).toMatchObject({
      items: [],
      amount: 2000,
      confirmAmount: 2000,
      refundMethod: 'cash',
    });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('a lowered store credit is only recorded, never credited to the wallet', async () => {
    const amountBox = await openWindow(vi.fn().mockResolvedValue(null));
    fireEvent.change(amountBox, { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('refundMethodLabel'), {
      target: { value: 'store_credit' },
    });
    // store credit asks for the tick on the exact figure, like cash
    fireEvent.click(screen.getByText('confirm'));
    expect(apiRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('refund-confirm'));
    fireEvent.click(screen.getByText('confirm'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(JSON.parse(apiRequest.mock.calls[0]![1].body)).toMatchObject({
      refundMethod: 'manual',
      amount: 2000,
      confirmAmount: 2000,
    });
  });
});
