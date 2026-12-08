// @vitest-environment jsdom
/** The shop owner sees the "check now" button on the three stock pages; a staff member does not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  role: 'store_admin',
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1' }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiGet: h.apiGet,
  apiPost: h.apiPost,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: h.role } }) }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => h.toast,
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import DashboardPage from './dashboard/page';
import ReorderPage from './reorder/page';
import DeadstockPage from './deadstock/page';

const PAGES = [
  ['dashboard', DashboardPage, 'lowStockScanNow', 'low-stock'],
  ['reorder', ReorderPage, 'rescanNow', 'reorder'],
  ['deadstock', DeadstockPage, 'rescanNow', 'deadstock'],
] as const;

beforeEach(() => {
  h.apiGet.mockResolvedValue({ data: null, error: { message: 'x' } });
  h.apiPost.mockResolvedValue({ data: null, error: { message: 'x' } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each(PAGES)('check now on the %s page', (_name, Page, label, kind) => {
  it('the owner can press it', async () => {
    h.role = 'store_admin';
    render(<Page />);
    fireEvent.click(await screen.findByText(label));
    await waitFor(() =>
      expect(h.apiPost).toHaveBeenCalledWith(
        `/api/v1/stores/store-1/stock/${kind}-scan/run-now`,
        {}
      )
    );
  });

  it('a second check within the hour says so, without "could not start, try again"', async () => {
    h.role = 'store_admin';
    h.apiPost.mockResolvedValue({
      data: null,
      error: { code: 'RATE_LIMITED', message: 'already ran' },
    });
    render(<Page />);
    fireEvent.click(await screen.findByText(label));
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('already ran'));
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it('a staff member does not see it', async () => {
    h.role = 'staff';
    render(<Page />);
    await waitFor(() => expect(h.apiGet).toHaveBeenCalled());
    expect(screen.queryByText(label)).toBeNull();
  });
});
