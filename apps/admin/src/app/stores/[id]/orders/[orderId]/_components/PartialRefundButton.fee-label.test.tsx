// @vitest-environment jsdom
/**
 * REFUND-LIKE-SHOPIFY-1221: every line refunded to the original payment method gives the delivery fee back either way, so the
 * first delivery choice must not say "do not refund" there. It keeps saying it for cash and for a typed amount.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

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

describe('the first delivery choice when every line is ticked', () => {
  it('says the fee goes back only for the original payment method with no typed amount', async () => {
    apiGet.mockResolvedValue({ data: { quote }, error: null });
    render(<PartialRefundButton storeId="s" orderId="o" orderNumber="EB-1" currency="EGP" />);
    fireEvent.click(screen.getByRole('button', { name: 'button' }));
    fireEvent.click((await screen.findAllByRole('checkbox'))[0]!);
    expect(await screen.findByText('shippingNoneCardAll')).toBeTruthy();

    fireEvent.change(screen.getByTestId('refund-amount-input'), { target: { value: '50' } });
    expect(screen.getByText('shippingNone')).toBeTruthy();
    expect(screen.queryByText('shippingNoneCardAll')).toBeNull();

    fireEvent.click(screen.getByText('amountReset'));
    fireEvent.change(document.getElementById('partial-refund-method')!, {
      target: { value: 'cash' },
    });
    expect(screen.getByText('shippingNone')).toBeTruthy();
    expect(screen.queryByText('shippingNoneCardAll')).toBeNull();
  });
});
