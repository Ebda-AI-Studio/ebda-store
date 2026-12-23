// @vitest-environment jsdom
/** Row 4040: a commission setting that could not be read is not shown as the defaults, so Save cannot write them. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('@/lib/api', async importActual => ({
  ...(await importActual<typeof import('@/lib/api')>()),
  apiGet,
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
vi.mock('@ebda/ui', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
}));
const t = (key: string) => key;
vi.mock('@/i18n/useT', () => ({ useT: () => t }));
vi.mock('@/hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ enabled: true, isLoading: false, gate: null }),
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/ErrorState', () => ({
  ErrorState: ({ onRetry }: { onRetry: () => void }) => <button onClick={onRetry}>retry</button>,
}));
vi.mock('./_components/AffiliateStatsCards', () => ({ AffiliateStatsCards: () => null }));
vi.mock('./_components/AffiliatesTable', () => ({ AffiliatesTable: () => <p>the list</p> }));
vi.mock('./_components/AffiliateCommissionForm', () => ({ AffiliateCommissionForm: () => null }));
vi.mock('./_components/PayoutsHistory', () => ({ PayoutsHistory: () => null }));

import AffiliatesPage from './page';

afterEach(cleanup);

describe('affiliates: the config read fails', () => {
  it('shows the error with retry instead of the tabs, and retry reads again', async () => {
    let fail = true;
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/config') && fail
        ? { data: null, error: { code: 'X', message: 'no', status: 500 } }
        : { data: { affiliates: [], config: {} }, error: null }
    );
    render(<AffiliatesPage />);
    const retry = await screen.findByText('retry');
    expect(screen.queryByText('the list')).toBeNull();
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByText('the list')).toBeTruthy();
  });
});

describe('affiliates: the stats read fails', () => {
  it('says so with a retry instead of leaving the figures out in silence', async () => {
    let fail = true;
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/stats') && fail
        ? { data: null, error: { code: 'X', message: 'no', status: 500 } }
        : { data: { affiliates: [], config: {} }, error: null }
    );
    render(<AffiliatesPage />);
    const retry = await screen.findByText('retry');
    expect(screen.getByText('the list')).toBeTruthy();
    fail = false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('retry')).toBeNull());
  });
});
