// @vitest-environment jsdom
/**
 * The New return line-selection step shows the refund total for the ticked lines, quoted by the SERVER
 * (GET /orders/:id/refund-quote?items=...) and re-quoted when the selection changes. Nothing is computed in the client.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock('@ebda/ui', () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

const apiGet = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiRequest: vi.fn(),
}));

import { NewReturnModal } from './NewReturnModal';

const quote = (estimate: number | null, over: Record<string, unknown> = {}) => ({
  orderId: 'o1',
  orderNumber: 'ORD-1',
  status: 'delivered',
  paymentStatus: 'paid',
  currency: 'EGP',
  customerId: 'c1',
  total: 30000,
  paid: 30000,
  refunded: 0,
  refundable: 30000,
  paymentProvider: null,
  returnable: { ok: true },
  lines: [
    {
      orderItemId: 'l1',
      productId: 'p1',
      name: 'Shirt',
      unitPrice: 10000,
      quantity: 2,
      remaining: 2,
      trackInventory: false,
      bundleGroupId: null,
    },
    {
      orderItemId: 'l2',
      productId: 'p2',
      name: 'Hat',
      unitPrice: 10000,
      quantity: 1,
      remaining: 1,
      trackInventory: false,
      bundleGroupId: null,
    },
  ],
  estimate,
  coversWholeOrder: false,
  canRefundToOriginal: false,
  ...over,
});

afterEach(() => {
  cleanup();
  apiGet.mockReset();
});

describe('New return: finding the order', () => {
  it.each([
    ['ORDER_SEARCH_TOO_BROAD', 'searchTooBroad'],
    ['INTERNAL_ERROR', 'fetchFailed'],
  ])('a search refused with %s says so, never "no order"', async (code, text) => {
    apiGet.mockResolvedValueOnce({ data: null, error: { code, message: 'x' } });
    render(<NewReturnModal open storeId="s1" onClose={() => {}} onCreated={() => {}} />);
    fireEvent.change(screen.getByLabelText('orderLabel'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('search'));
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.queryByText('noDeliveredOrder')).toBeNull();
    // the next search that really finds nothing: the old message is gone
    apiGet.mockResolvedValueOnce({ data: { orders: [] }, error: null });
    fireEvent.click(screen.getByText('search'));
    expect(await screen.findByText('noDeliveredOrder')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('New return: the delivery fee is never left unsaid', () => {
  async function open(over: Record<string, unknown>) {
    apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/orders?'))
        return { data: { orders: [{ id: 'o1', orderNumber: 'ORD-1', status: 'delivered' }] } };
      return { data: { quote: quote(10000, over) } };
    });
    render(<NewReturnModal open storeId="s1" onClose={() => {}} onCreated={() => {}} />);
    fireEvent.change(screen.getByLabelText('orderLabel'), { target: { value: 'ORD-1' } });
    fireEvent.click(screen.getByText('search'));
    fireEvent.click(await screen.findByText('ORD-1'));
    fireEvent.click(await screen.findByLabelText(/Shirt/));
  }

  it('a partial return says the delivery fee stays with the store, with the server figure', async () => {
    await open({ shipping: 6000 });
    const note = await screen.findByTestId('new-return-delivery');
    expect(note.textContent).toContain('deliveryKept');
    expect(note.textContent).toContain('"amount":"60.00"');
  });

  it('a whole-order return says it depends on the refund method', async () => {
    await open({ shipping: 6000, coversWholeOrder: true });
    expect((await screen.findByTestId('new-return-delivery')).textContent).toContain(
      'deliveryDependsOnMethod'
    );
  });

  it('no delivery fee, no sentence about it', async () => {
    await open({ shipping: 0 });
    await screen.findByTestId('new-return-estimate');
    await waitFor(() =>
      expect(screen.getByTestId('new-return-estimate').textContent).toContain('"amount"')
    );
    expect(screen.queryByTestId('new-return-delivery')).toBeNull();
  });
});

describe('New return: refund total on the line-selection step', () => {
  it('shows the server-quoted total for the ticked lines and re-quotes on change', async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/orders?'))
        return { data: { orders: [{ id: 'o1', orderNumber: 'ORD-1', status: 'delivered' }] } };
      if (url.includes('items=')) {
        const items = JSON.parse(decodeURIComponent(url.split('items=')[1]));
        const units = items.reduce((n: number, i: { quantity: number }) => n + i.quantity, 0);
        return { data: { quote: quote(units * 10000) } };
      }
      return { data: { quote: quote(null) } };
    });
    render(<NewReturnModal open storeId="s1" onClose={() => {}} onCreated={() => {}} />);
    fireEvent.change(screen.getByLabelText('orderLabel'), { target: { value: 'ORD-1' } });
    fireEvent.click(screen.getByText('search'));
    fireEvent.click(await screen.findByText('ORD-1'));
    // nothing ticked: the prompt, no amount
    const box = await screen.findByTestId('new-return-estimate');
    expect(box.textContent).toBe('pickLines');
    // tick the first line (2 units open, default quantity = remaining): the server's quote for 2 units
    fireEvent.click(await screen.findByLabelText(/Shirt/));
    await waitFor(() =>
      expect(screen.getByTestId('new-return-estimate').textContent).toContain('"amount":"200.00"')
    );
    expect(screen.getByTestId('new-return-estimate').textContent).toContain('"currency":"EGP"');
    // tick the second line too: re-quoted for 3 units
    fireEvent.click(screen.getByLabelText(/Hat/));
    await waitFor(() =>
      expect(screen.getByTestId('new-return-estimate').textContent).toContain('"amount":"300.00"')
    );
  });
});
