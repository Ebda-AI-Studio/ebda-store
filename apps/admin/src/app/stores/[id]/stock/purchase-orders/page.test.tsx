// @vitest-environment jsdom
/**
 * Purchase Orders list: the TOTAL column reads the API's `total` (piastres). It read a field the API never sends
 * (`totalCost`), so every row showed «NaN.NaN».
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const { apiGetPage } = vi.hoisted(() => ({ apiGetPage: vi.fn() }));

vi.mock('@/lib/api', async importActual => ({
  ...(await importActual<typeof import('@/lib/api')>()),
  apiGetPage,
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@/i18n/useT', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key });
  return { useT: () => t };
});
vi.mock('@/components/ui/Button', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/SearchInput', () => ({ SearchInput: () => null }));
vi.mock('@/components/PageControls', () => ({ PageControls: () => null }));
vi.mock('@/components/OrderStatusBadge', () => ({ OrderStatusBadge: () => null }));
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }));
vi.mock('@/components/PageState', () => ({
  PageState: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/mobile/DataTable', () => ({
  DataTable: ({
    columns,
    rows,
  }: {
    columns: Array<{ header: string; cell: (r: unknown) => React.ReactNode }>;
    rows: unknown[];
  }) => (
    <div>
      {rows.map((r, i) => (
        <div key={i} data-testid="po-row">
          {columns.map(c => (
            <span key={c.header} data-col={c.header}>
              {c.cell(r)}
            </span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

import PurchaseOrdersPage from './page';

const row = (over: Record<string, unknown>) => ({
  id: 'po1',
  poNumber: 'PO-2026-000001',
  status: 'draft',
  expectedDate: null,
  receivedAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  supplier: { id: 's1', name: 'Atelier' },
  total: 0,
  ...over,
});

beforeEach(() => {
  apiGetPage.mockReset();
});
afterEach(cleanup);

describe('purchase orders list: TOTAL column', () => {
  it('shows the order total in piastres as a decimal, never NaN', async () => {
    apiGetPage.mockResolvedValue({
      data: [row({ total: 125050 }), row({ id: 'po2', total: 0 })],
      meta: { page: 1, perPage: 50, total: 2, totalPages: 1 },
      error: null,
    });
    render(<PurchaseOrdersPage />);
    await waitFor(() => expect(screen.getAllByTestId('po-row')).toHaveLength(2));
    const cells = screen
      .getAllByTestId('po-row')
      .map(r => r.querySelector('[data-col="total"]')!.textContent);
    expect(cells).toEqual(['1250.50', '0.00']);
    expect(document.body.textContent).not.toMatch(/NaN/);
  });
});
