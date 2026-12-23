// @vitest-environment jsdom
/** The audit log page: a failed read is an error with a retry, never "no entries". */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiGet: vi.fn(), router: { replace: vi.fn(), push: vi.fn() } }));

vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('@/i18n/useT', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useT: () => t };
});
vi.mock('../../lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  apiGet: h.apiGet,
}));
const user = { id: 'u1', role: 'super_admin' };
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user }) }));
vi.mock('../../contexts/StoreContext', () => ({ useStore: () => ({ selectedStoreId: 'all' }) }));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import AuditLogsPage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('audit log page', () => {
  it('renders a dedicated store field for named, unresolved, and platform events', async () => {
    const entry = {
      action: 'page.deleted',
      resourceType: 'page',
      resourceId: 'sample-page',
      createdAt: '2026-12-21T00:00:00Z',
    };
    h.apiGet.mockResolvedValueOnce({
      data: {
        logs: [
          { ...entry, id: 'a1', storeId: 's1', store: { id: 's1', name: 'Example Shop' } },
          { ...entry, id: 'a2', storeId: 's2' },
          { ...entry, id: 'a3', storeId: null, action: 'audit.platform_viewed' },
        ],
        meta: {},
      },
      error: null,
    });
    render(<AuditLogsPage />);
    const shop = await screen.findByRole('link', { name: 'Example Shop' });
    expect(shop.getAttribute('href')).toBe('/stores/s1');
    expect(shop.closest('dl')?.querySelector('dt')?.textContent).toBe('storeLabel');
    expect(screen.getByText('storeUnavailable')).toBeTruthy();
    expect(screen.getByText('noStore')).toBeTruthy();
  });
  it('shows an error and a retry when the log cannot be read', async () => {
    h.apiGet.mockResolvedValueOnce({ data: null, error: { code: 'X', message: 'x' } });
    render(<AuditLogsPage />);
    expect(await screen.findByText('loadFailed')).toBeTruthy();
    expect(screen.queryByText('empty')).toBeNull();

    h.apiGet.mockResolvedValue({ data: { logs: [], meta: {} }, error: null });
    fireEvent.click(screen.getByText('defaultRetry'));
    await waitFor(() => expect(screen.getByText('empty')).toBeTruthy());
    expect(screen.queryByText('loadFailed')).toBeNull();
  });
});
