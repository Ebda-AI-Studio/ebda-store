// @vitest-environment jsdom
/** A shop owner whose shop list could not be read is not sent to set up a new shop: the home says so, with a retry. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { replace, reload, list } = vi.hoisted(() => ({
  replace: vi.fn(),
  reload: vi.fn(),
  list: { loadError: 'boom' },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('../i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('../contexts/StoreContext', () => ({
  useStore: () => ({
    stores: [],
    selectedStoreId: 'all',
    isLoading: false,
    loadError: list.loadError,
    reload,
  }),
}));
vi.mock('../lib/api', () => ({ apiGet: vi.fn() }));
vi.mock('../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import DashboardPage from './page';

afterEach(() => {
  list.loadError = 'boom';
  cleanup();
  vi.clearAllMocks();
});

describe('the home screen when the shop list could not be read', () => {
  it('shows the error with retry and does not send the owner to onboarding', () => {
    render(<DashboardPage />);
    expect(screen.getByText('boom')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('defaultRetry'));
    expect(reload).toHaveBeenCalled();
  });

  it('does the same when the failure has no readable words', () => {
    list.loadError = '';
    render(<DashboardPage />);
    expect(screen.getByRole('alert').textContent).toContain('defaultTitle');
    expect(replace).not.toHaveBeenCalled();
  });
});
