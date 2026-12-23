// @vitest-environment jsdom
/**
 * REFUND-AMOUNT-CONFIRM-1223: money handed back is sent only after its figure is ticked, the tick clears on any change, the figure
 * sent is the figure shown, and ticked lines cannot be given less than they are due.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiRequest } = vi.hoisted(() => ({ apiGet: vi.fn(), apiRequest: vi.fn() }));
vi.mock('../../../../../../lib/api', () => ({ apiGet, apiRequest }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@ebda/ui', () => ({
  Modal: ({ children, isOpen }: { children: React.ReactNode; isOpen?: boolean }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
  useToast: () => ({ success: vi.fn() }),
}));

import { PartialRefundButton } from './PartialRefundButton';

const quote = {
  orderId: 'o',
  orderNumber: 'EB-1',
  currency: 'EGP',
  paid: 16000,
  refunded: 0,
  refundable: 16000,
  paymentProvider: 'paymob',
  canRefundToOriginal: true,
  returnable: { ok: true },
  lines: [
    {
      orderItemId: 'tee',
      name: 'Tee',
      unitPrice: 10000,
      quantity: 1,
      remaining: 1,
      trackInventory: false,
      bundleGroupId: null,
    },
  ],
  shippingRefundable: 6000,
  estimate: 10000,
  coversWholeOrder: true,
};

afterEach(cleanup);

describe('confirming a refund handed back by the merchant', () => {
  it('sends the ticked figure only, and clears the tick on a change', async () => {
    apiGet.mockResolvedValue({ data: { quote }, error: null });
    apiRequest.mockResolvedValue({ data: { refundAmount: 10000 }, error: null });
    render(<PartialRefundButton storeId="s" orderId="o" orderNumber="EB-1" currency="EGP" />);
    fireEvent.click(screen.getByRole('button', { name: 'button' }));
    fireEvent.click((await screen.findAllByRole('checkbox'))[0]!);
    fireEvent.change(document.getElementById('partial-refund-method')!, {
      target: { value: 'cash' },
    });
    fireEvent.change(document.getElementById('partial-refund-reason')!, {
      target: { value: 'damaged' },
    });
    const submit = () => screen.getByRole('button', { name: 'confirm' }) as HTMLButtonElement;
    const tick = () => screen.getByTestId('refund-confirm') as HTMLInputElement;
    const amount = () => screen.getByTestId('refund-amount-input');
    expect(submit().disabled).toBe(true);
    // ticking a line quotes again: the figure can be ticked only once that answer is in
    fireEvent.click(await screen.findByTestId('refund-confirm'));
    expect(submit().disabled).toBe(false);

    // below what the ticked line is due: nothing to tick, nothing to send
    fireEvent.change(amount(), { target: { value: '50' } });
    expect(screen.getByText('amountBelowDue')).toBeTruthy();
    expect(screen.queryByTestId('refund-confirm')).toBeNull();
    expect(submit().disabled).toBe(true);

    fireEvent.click(screen.getByText('amountReset'));
    expect(tick().checked).toBe(false);
    fireEvent.click(tick());
    fireEvent.click(submit());
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(JSON.parse(apiRequest.mock.calls[0]![1].body)).toMatchObject({
      confirmAmount: 10000,
      refundMethod: 'cash',
    });
  });
});
