// @vitest-environment jsdom
/** Super-admin closed stores: the owner is reachable (mailto + tel), the purge date shows, a gone owner says so. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('../../lib/api', () => ({ apiGet }));
vi.mock('../../components/ui/Button', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
}));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/RequireSuperAdmin', () => ({
  RequireSuperAdmin: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../i18n/useT', () => {
  const t = (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key;
  return { useT: () => t };
});
vi.mock('@ebda/ui', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

import ClosedStoresPage from './page';

const base = {
  nameAr: null,
  plan: 'starter',
  createdAt: '2025-01-01T00:00:00Z',
  closedAt: '2026-12-01T00:00:00Z',
  ownerLookup: 'ok' as const,
  purgeEarliestAt: '2027-03-01T00:00:00Z',
  purgeDue: false,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('closed stores page', () => {
  it('links the owner email and phone, with 44px tap targets', async () => {
    apiGet.mockResolvedValue({
      data: {
        stores: [
          {
            ...base,
            id: 's1',
            name: 'Acme',
            slug: 'acme',
            owner: { name: 'Mona Adel', email: 'mona@example.com', phone: '+201000000000' },
          },
        ],
      },
      error: null,
    });
    render(<ClosedStoresPage />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/api/v1/admin/closed-stores?page=1'));
    const mail = (await screen.findAllByText('mona@example.com'))[0].closest('a')!;
    expect(mail.getAttribute('href')).toBe('mailto:mona@example.com');
    expect(mail.className).toContain('min-h-11');
    const tel = screen.getAllByText('+201000000000')[0].closest('a')!;
    expect(tel.getAttribute('href')).toBe('tel:+201000000000');
    expect(screen.getAllByText('purgeNotYetDue').length).toBeGreaterThan(0);
    // error-tracking click breadcrumbs record aria-label and title: neither names the owner
    for (const a of [mail, tel]) {
      expect(a.getAttribute('aria-label')).toBeNull();
      expect(a.getAttribute('title')).toBeNull();
    }
    // analytics click capture skips everything that shows who the owner is
    for (const el of ['Mona Adel', 'mona@example.com', '+201000000000'].flatMap(x =>
      screen.getAllByText(x)
    ))
      expect(el.closest('.ph-no-capture')).not.toBeNull();
  });

  it('shows the date in Cairo, whatever clock the browser has', async () => {
    apiGet.mockResolvedValue({
      data: {
        // 00:30 on 2 December in Cairo, still 1 December in UTC
        stores: [
          {
            ...base,
            closedAt: '2026-12-01T22:30:00Z',
            id: 's2',
            name: 'Late',
            slug: 'late',
            owner: null,
          },
        ],
      },
      error: null,
    });
    render(<ClosedStoresPage />);
    expect((await screen.findAllByText('02/12/2026')).length).toBeGreaterThan(0);
  });

  it('asks for the next page only when there is one', async () => {
    apiGet.mockResolvedValue({ data: { stores: [], total: 25, pageSize: 20 }, error: null });
    render(<ClosedStoresPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'next' }));
    await waitFor(() =>
      expect(apiGet).toHaveBeenLastCalledWith('/api/v1/admin/closed-stores?page=2')
    );
  });

  it('asks again when the person presses try again after a failed load', async () => {
    apiGet.mockResolvedValueOnce({ data: null, error: { code: 'REQUEST_FAILED' } });
    apiGet.mockResolvedValueOnce({ data: { stores: [] }, error: null });
    render(<ClosedStoresPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'retry' }))[0]);
    expect((await screen.findAllByText('empty')).length).toBeGreaterThan(0);
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('says so when the owner account is gone, and shows the empty state', async () => {
    apiGet.mockResolvedValueOnce({
      data: {
        stores: [
          { ...base, id: 's2', name: 'Gone', slug: 'gone', owner: null, ownerLookup: 'gone' },
        ],
      },
      error: null,
    });
    render(<ClosedStoresPage />);
    expect((await screen.findAllByText('ownerGone')).length).toBeGreaterThan(0);
    cleanup();
    apiGet.mockResolvedValueOnce({ data: { stores: [] }, error: null });
    render(<ClosedStoresPage />);
    expect((await screen.findAllByText('empty')).length).toBeGreaterThan(0);
  });
});
