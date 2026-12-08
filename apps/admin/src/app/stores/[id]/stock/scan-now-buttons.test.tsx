// @vitest-environment jsdom
/** The owner of a shop that has the check sees "check now" on the three stock pages; a staff member or a shop without it does not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  role: 'store_admin',
  has: true,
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
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({
    isLoading: false,
    isEnabled: (key: string) => key !== 'inventory.stock_alerts' || h.has,
  }),
}));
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
  h.has = true;
  h.apiGet.mockImplementation(async (path: string) =>
    /reorder-suggestions|deadstock-flags/.test(path)
      ? { data: { data: [], meta: { total: 0 }, scanAvailable: h.has }, error: null }
      : { data: null, error: { message: 'x' } }
  );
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

  it.each([
    ['a second check within the hour', 'RATE_LIMITED'],
    ['a plan that lost the check meanwhile', 'FEATURE_DISABLED'],
  ])('%s: says so, never "running" or "could not start, try again"', async (_case, code) => {
    h.role = 'store_admin';
    h.apiPost.mockResolvedValue({ data: null, error: { code, message: 'the reason' } });
    render(<Page />);
    fireEvent.click(await screen.findByText(label));
    await waitFor(() => expect(h.toast.info).toHaveBeenCalledWith('the reason'));
    expect(h.toast.info).toHaveBeenCalledTimes(1);
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it('the owner of a shop without this check does not see it', async () => {
    h.role = 'store_admin';
    h.has = false;
    render(<Page />);
    await waitFor(() => expect(h.apiGet).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByText(label)).toBeNull();
  });

  it('a staff member does not see it', async () => {
    h.role = 'staff';
    render(<Page />);
    await waitFor(() => expect(h.apiGet).toHaveBeenCalled());
    expect(screen.queryByText(label)).toBeNull();
  });
});

const BASIC = { code: 'basic', nameEn: 'Basic', nameAr: 'الأساسية' };
const listWithout = (scanUpgradeTo: typeof BASIC | null) =>
  h.apiGet.mockImplementation(async (path: string) =>
    /reorder-suggestions|deadstock-flags/.test(path)
      ? {
          // an old, open suggestion of a check the shop no longer has
          data: { data: [{ id: 'old' }], meta: { total: 3 }, scanAvailable: false, scanUpgradeTo },
          error: null,
        }
      : { data: null, error: { message: 'x' } }
  );

describe.each([
  ['reorder', ReorderPage],
  ['deadstock', DeadstockPage],
] as const)('the %s page of a shop without the check', (_name, Page) => {
  beforeEach(() => {
    h.role = 'store_admin';
  });

  it('shows the upgrade card that leads to the plan with the check, not the old list', async () => {
    listWithout(BASIC);
    render(<Page />);
    const cta = await screen.findByText('upgradeCta');
    expect(cta.getAttribute('href')).toBe('/stores/store-1/billing?plan=basic#plans');
    expect(screen.getByText('unlocks')).toBeTruthy();
    expect(screen.queryByText('empty')).toBeNull();
    expect(screen.queryByText('card.dismiss')).toBeNull();
  });

  it('names no plan when the check was switched off for the store', async () => {
    listWithout(null);
    render(<Page />);
    expect(await screen.findByText('emptyNoScan')).toBeTruthy();
    expect(screen.queryByText('upgradeCta')).toBeNull();
    expect(screen.queryByText('empty')).toBeNull();
  });
});

it('the stock overview does not count the suggestions of a check the shop does not have', async () => {
  h.role = 'store_admin';
  h.has = false;
  listWithout(BASIC);
  render(<DashboardPage />);
  await waitFor(() => expect(screen.getAllByText('checkOffPlan')).toHaveLength(2));
  expect(screen.queryByText('3')).toBeNull();
  expect(screen.queryByText('viewAll')).toBeNull();
  expect(screen.getByText('alertsOff')).toBeTruthy();
});
