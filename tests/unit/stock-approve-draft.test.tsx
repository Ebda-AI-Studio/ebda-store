// @vitest-environment jsdom
/**
 * A stock adjustment saved as a draft must be approvable from the list: one press, sent once, and only offered to a store admin.
 * The bulk backorder confirm must not claim a number of products (the server changes every active one, not the rows on screen).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import en from '../../apps/admin/src/i18n/messages/en.json';

const state = vi.hoisted(() => ({ role: 'store_admin', posts: [] as string[], unitCost: 100 }));

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true, rich: (k: string) => k }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => {
  const params = { id: 's1' };
  const router = { push: () => {}, refresh: () => {} };
  return { useParams: () => params, useRouter: () => router };
});
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: async () => ({
    data: [
      {
        id: 'd1',
        adjustmentNumber: 'ADJ-1',
        type: 'cycle_count',
        status: 'draft',
        createdAt: '2026-12-01T00:00:00Z',
        totalValueImpact: 0,
        items: [
          {
            id: 'i1',
            deltaQty: -2,
            unitCost: state.unitCost,
            product: { name: 'Tee' },
            variant: { sku: 'T-M', title: 'M' },
          },
        ],
      },
    ],
    error: null,
  }),
  apiPost: (url: string) => {
    state.posts.push(url);
    return new Promise(() => {});
  },
}));
vi.mock('../../apps/admin/src/lib/auth', () => ({
  useAuth: () => ({ user: { role: state.role } }),
}));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/admin/src/components/DateRangePicker', () => ({ DateRangePicker: () => null }));
vi.mock('../../apps/admin/src/components/SearchInput', () => ({ SearchInput: () => null }));

import { ToastProvider } from '@ebda/ui';
import StockAdjustmentsPage from '../../apps/admin/src/app/stores/[id]/stock/adjustments/page';

const page = () => (
  <ToastProvider>
    <StockAdjustmentsPage />
  </ToastProvider>
);

afterEach(() => {
  cleanup();
  state.role = 'store_admin';
  state.unitCost = 100;
  state.posts.length = 0;
});

describe('draft stock adjustments', () => {
  it('the draft row says what will change: the product, the size and the amount', async () => {
    render(page());
    await screen.findAllByRole('button', { name: 'approve' });
    const line = screen.getAllByRole('listitem')[0];
    expect(line.textContent).toContain('Tee (M)');
    expect(line.textContent).toMatch(/2/);
    expect(line.textContent).toMatch(/[-−]/);
  });

  it('a value that is not known (no cost price) is a dash, not a zero', async () => {
    state.unitCost = 0;
    render(page());
    await screen.findAllByText('ADJ-1');
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.queryByText(/0\.00/)).toBeNull();
  });

  it('a store admin approves with one press, sent once', async () => {
    render(page());
    const buttons = await screen.findAllByRole('button', { name: 'approve' });
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(state.posts).toEqual(['/api/v1/stores/s1/stock-adjustments/d1/post']);
  });

  it('staff are not offered approval', async () => {
    state.role = 'staff';
    render(page());
    await screen.findAllByText('ADJ-1');
    expect(screen.queryByRole('button', { name: 'approve' })).toBeNull();
  });
});

describe('bulk backorder confirm', () => {
  it('claims no number of products', () => {
    for (const messages of [ar, en])
      expect(messages.stock.inventory.backorderObject).not.toContain('{count}');
  });
});
