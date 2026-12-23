// @vitest-environment jsdom
/** REFUND-FIXES-1222 (2): the order page's "I paid this back" card. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiRequest } = vi.hoisted(() => ({ apiGet: vi.fn(), apiRequest: vi.fn() }));
vi.mock('../../../../../../lib/api', () => ({ apiGet, apiRequest }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('./PortalModal', () => ({
  PortalModal: ({ children, isOpen }: { children: React.ReactNode; isOpen: boolean }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));

import { BackorderPaybackCard } from './BackorderPaybackCard';

const line = {
  lineId: 'l1',
  name: 'Scarf',
  quantity: 1,
  owed: 5000,
  paidBack: null,
  method: null,
  reference: null,
  unbooked: false,
};

const mount = () =>
  render(<BackorderPaybackCard storeId="s" orderId="o" currency="EGP" canRefund />);

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  apiRequest.mockReset();
});

describe('paid-back card', () => {
  it('records the amount, method and reference of the line', async () => {
    apiGet.mockResolvedValue({ data: { lines: [line], closed: false } });
    apiRequest.mockResolvedValue({ data: { amount: 5000 }, error: null });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'button' }));
    // the whole sum owed, shown and not editable
    expect(screen.queryByTestId('refund-amount')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('owed');
    fireEvent.change(screen.getByLabelText('reference'), { target: { value: 'TRX-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'confirm' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    const [url, init] = apiRequest.mock.calls[0]!;
    expect(url).toContain('/backorder-paybacks/l1');
    expect(JSON.parse(init.body)).toEqual({ amount: 5000, method: 'cash', reference: 'TRX-1' });
  });

  it('a recorded line offers no second press', async () => {
    apiGet.mockResolvedValue({
      data: { lines: [{ ...line, paidBack: 5000, method: 'cash' }], closed: false },
    });
    mount();
    expect(await screen.findByText('paidCash')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'button' })).toBeNull();
  });

  it('a failed first read says so with a retry, never an empty space', async () => {
    apiGet
      .mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
      .mockResolvedValue({ data: { lines: [line], closed: false }, error: null });
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain('boom');
    expect(screen.queryByRole('button', { name: 'button' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'defaultRetry' }));
    expect(await screen.findByRole('button', { name: 'button' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed read after recording keeps the lines and takes no second payback', async () => {
    apiGet
      .mockResolvedValueOnce({ data: { lines: [line], closed: false }, error: null })
      .mockResolvedValue({ data: null, error: { message: 'boom' } });
    apiRequest.mockResolvedValue({ data: { amount: 5000 }, error: null });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'button' }));
    fireEvent.click(screen.getByRole('button', { name: 'confirm' }));
    expect((await screen.findByRole('alert')).textContent).toContain('boom');
    expect(screen.getByText('Scarf')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'button' }).disabled).toBe(true);
  });
});
