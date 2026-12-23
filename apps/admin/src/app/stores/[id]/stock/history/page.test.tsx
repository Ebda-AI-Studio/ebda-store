// @vitest-environment jsdom
/** Row 3711: the merchant sees each change of a product's stock with time, reason and order; a failed read shows a retry, not an empty list. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiGet = vi.fn();
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
const locale = vi.hoisted(() => ({ value: 'en' }));
vi.mock('next-intl', () => ({ useLocale: () => locale.value }));
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiGet: (...a: unknown[]) => apiGet(...a),
}));
vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { has: () => true }),
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import StockHistoryPage from './page';

const row = {
  id: 'h1',
  type: 'sale',
  quantity: -2,
  newStock: 8,
  reason: null,
  reference: 'ORD-1',
  createdAt: '2026-12-20T10:00:00Z',
  product: { id: 'p1', name: 'Mug', nameAr: null, sku: 'MUG-1' },
};

beforeEach(() => {
  apiGet.mockReset();
  locale.value = 'en';
});
afterEach(cleanup);

describe('stock history page', () => {
  it('lists the change, the stock after it and the order behind it', async () => {
    apiGet.mockResolvedValue({
      data: { history: [row], pagination: { page: 1, totalPages: 1 } },
      error: null,
    });
    render(<StockHistoryPage />);
    await waitFor(() => expect(screen.getAllByText('Mug').length).toBeGreaterThan(0));
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/stores/store-1/inventory/history')
    );
    expect(screen.getAllByText('\u22122').length).toBeGreaterThan(0);
    expect(screen.getAllByText('ORD-1').length).toBeGreaterThan(0);
  });

  it('names the product in the language of the screen', async () => {
    const named = { ...row, product: { ...row.product!, nameAr: 'كوب' } };
    apiGet.mockResolvedValue({
      data: { history: [named], pagination: { page: 1, totalPages: 1 } },
      error: null,
    });
    const { unmount } = render(<StockHistoryPage />);
    await waitFor(() => expect(screen.getAllByText('Mug').length).toBeGreaterThan(0));
    expect(screen.queryByText('كوب')).toBeNull();
    unmount();
    locale.value = 'ar';
    render(<StockHistoryPage />);
    await waitFor(() => expect(screen.getAllByText('كوب').length).toBeGreaterThan(0));
  });

  it('a failed "show more" keeps the rows and offers an inline retry', async () => {
    apiGet.mockResolvedValueOnce({
      data: { history: [row], pagination: { page: 1, totalPages: 2 } },
      error: null,
    });
    apiGet.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    render(<StockHistoryPage />);
    await waitFor(() => expect(screen.getAllByText('Mug').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('loadFailed'));
    expect(screen.getAllByText('Mug').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'retry' })).toBeTruthy();
  });

  it('a failed read is an error with a retry, not an empty list', async () => {
    apiGet.mockResolvedValue({ data: null, error: { message: 'down' } });
    render(<StockHistoryPage />);
    await waitFor(() => expect(screen.getByText('loadFailed')).toBeTruthy());
    expect(screen.queryByText('emptyState')).toBeNull();
  });
});
