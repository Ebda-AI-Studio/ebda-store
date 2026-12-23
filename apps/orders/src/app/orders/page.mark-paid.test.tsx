// @vitest-environment jsdom
/**
 * Row 3882: selecting several orders exists only to mark them paid, and the API
 * refuses a platform super-admin, so the list offers that role no selection.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';

const auth = vi.hoisted(() => ({ role: 'store_admin' }));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ isLoading: false, isAuthenticated: true, user: { role: auth.role } }),
}));
vi.mock('@/lib/api', () => ({
  apiGet: async () => ({
    data: {
      orders: [
        {
          id: 'o1',
          status: 'confirmed',
          paymentStatus: 'unpaid',
          payments: [{ provider: 'cod' }],
        },
      ],
      pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
    },
  }),
  apiPost: async () => ({}),
}));
vi.mock('@/contexts/StoreContext', () => ({
  useStore: () => ({ selectedStoreId: 's1', isLoading: false }),
}));
vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES.en, dir: 'ltr', locale: 'en' }),
}));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ notify: () => {} }) }));
vi.mock('@/components/AppHeader', () => ({ AppHeader: () => null }));
vi.mock('@/components/OrderCard', () => ({ OrderCard: () => <div>order-card</div> }));
vi.mock('@/components/InstallPrompt', () => ({ InstallPrompt: () => null }));
vi.mock('@/components/MissingReceipts', () => ({ MissingReceipts: () => null }));
vi.mock('@/components/EnableNotifications', () => ({ EnableNotifications: () => null }));
vi.mock('@/components/NewOrderWatcher', () => ({ NewOrderWatcher: () => null }));

import OrdersListPage from './page';

afterEach(() => cleanup());

describe('orders list - bulk mark paid (row 3882)', () => {
  it('the owner can select an order and is offered mark paid', async () => {
    auth.role = 'store_admin';
    render(<OrdersListPage />);
    await screen.findByText('order-card');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText(MESSAGES.en.bulk.markPaid)).toBeTruthy();
  });

  it('a platform super-admin gets no selection and no mark paid', async () => {
    auth.role = 'super_admin';
    render(<OrdersListPage />);
    await screen.findByText('order-card');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByLabelText(MESSAGES.en.bulk.markPaid)).toBeNull();
  });
});
