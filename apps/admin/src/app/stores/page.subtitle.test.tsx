// @vitest-environment jsdom
/**
 * The Stores list tells a merchant how many stores THEY have, not "stores on the platform"; only the
 * platform owner sees the platform wording.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const auth = vi.hoisted(() => ({ role: 'owner' }));
const api = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}|${JSON.stringify(v)}` : k),
}));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ subtitle, children }: { subtitle?: string; children: ReactNode }) => (
    <div>
      <p data-testid="subtitle">{subtitle}</p>
      {children}
    </div>
  ),
}));
vi.mock('../../lib/api', () => api);
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { role: auth.role } }) }));
vi.mock('./_components/useDeleteStore', () => ({
  useDeleteStore: () => ({ requestDelete: vi.fn(), dialog: null }),
}));
vi.mock('./_components/StoresSkeleton', () => ({ StoresSkeleton: () => null }));

vi.mock('@/components/RowActions', () => ({ RowActions: () => null }));
vi.mock('@/lib/store-url', () => ({ getStoreDisplayUrl: (store: Store) => store.slug }));

import StoresPage from './page';
import type { Store } from './_components/types';

const makeStore = (id: string, name: string, status: Store['status']): Store => ({
  id,
  name,
  slug: id,
  domain: null,
  plan: 'free',
  createdAt: '2026-12-17T00:00:00Z',
  owner: null,
  status,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const open = async (role: string) => {
  auth.role = role;
  api.apiGet.mockResolvedValue({
    data: {
      stores: [makeStore('a', 'Example', 'active')],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    },
  });
  render(<StoresPage />);
  await waitFor(() => expect(screen.getByTestId('subtitle').textContent).not.toBe(''));
  return screen.getByTestId('subtitle').textContent;
};

describe('Stores list subtitle', () => {
  it('a merchant sees their own count', async () => {
    expect(await open('owner')).toBe('subtitleCountOwn|{"count":1}');
  });
  it('the platform owner sees the platform wording', async () => {
    expect(await open('super_admin')).toBe('subtitleCount|{"count":1}');
  });
});

describe('Stores search and filters for a one-shop merchant', () => {
  it('are hidden for a merchant with one shop and stay for the platform owner', async () => {
    await open('owner');
    await screen.findByText('Example');
    expect(screen.queryByRole('textbox', { name: 'searchPlaceholder' })).toBeNull();
    cleanup();
    await open('super_admin');
    expect(await screen.findByRole('textbox', { name: 'searchPlaceholder' })).toBeTruthy();
  });
});

describe('Stores directory paging and filters', () => {
  const directory = [
    ...Array.from({ length: 9 }, (_, i) => makeStore(`active-${i}`, `Live store ${i}`, 'active')),
    makeStore('suspended-1', 'Suspended store one', 'suspended'),
    makeStore('suspended-2', 'Suspended store two', 'suspended'),
    makeStore('older-store', 'Older inactive store', 'inactive'),
  ];
  const response = (endpoint: string, headers?: Record<string, string>) => {
    const query = new URL(endpoint, 'https://example.test').searchParams;
    const page = Number(query.get('page'));
    const limit = Number(query.get('limit'));
    const status = query.get('status');
    const term = decodeURIComponent(headers?.['X-Search-Query'] ?? '').toLowerCase();
    const matching = directory.filter(
      s => (!status || status === s.status) && (!term || s.slug.includes(term))
    );
    return {
      data: {
        stores: matching.slice((page - 1) * limit, page * limit),
        pagination: {
          page,
          limit,
          total: matching.length,
          totalPages: Math.ceil(matching.length / limit),
        },
      },
    };
  };

  async function start() {
    auth.role = 'super_admin';
    api.apiGet.mockImplementation(async (url, headers) => response(url, headers));
    render(<StoresPage />);
    expect(await screen.findByText('Live store 0')).toBeTruthy();
  }

  it.each([
    ['Active', 'Live store 0'],
    ['Inactive', 'Older inactive store'],
    ['Suspended', 'Suspended store one'],
  ])('returns to page 1 when choosing %s from page 2', async (filter, name) => {
    await start();
    fireEvent.click(screen.getByRole('button', { name: 'next' }));
    await screen.findByText('Older inactive store');
    fireEvent.click(screen.getByRole('radio', { name: `filter${filter}` }));
    await waitFor(() =>
      expect(
        api.apiGet.mock.calls.find(([url]) => url.includes(`status=${filter.toLowerCase()}`))?.[0]
      ).toContain(`page=1&limit=10&status=${filter.toLowerCase()}`)
    );
    expect(await screen.findByText(name)).toBeTruthy();
  });

  it('searches older pages by slug without exposing the term in the URL, and clears empty filters', async () => {
    await start();
    const search = screen.getByRole('textbox', { name: 'searchPlaceholder' });
    fireEvent.change(search, { target: { value: 'older-store' } });
    fireEvent.click(screen.getByRole('button', { name: 'search' }));
    expect(await screen.findByText('Older inactive store')).toBeTruthy();
    expect(api.apiGet.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      '/api/v1/admin/stores?page=1&limit=10',
      { 'X-Search-Query': 'older-store' },
    ]);
    fireEvent.click(screen.getByRole('radio', { name: 'filterActive' }));
    const clear = await screen.findByRole('button', { name: 'clearFilters' });
    expect(screen.queryByText('emptyCta')).toBeNull();
    fireEvent.click(clear);
    expect(await screen.findByText('Live store 0')).toBeTruthy();
  });

  it('keeps the newer result if a previous request finishes late', async () => {
    let resolveActive: (value: ReturnType<typeof response>) => void = () => {};
    auth.role = 'super_admin';
    api.apiGet.mockImplementation((url: string, headers) =>
      url.includes('status=active')
        ? new Promise(resolve => {
            resolveActive = resolve;
          })
        : Promise.resolve(response(url, headers))
    );
    render(<StoresPage />);
    await screen.findByText('Live store 0');
    fireEvent.click(screen.getByRole('radio', { name: 'filterActive' }));
    await waitFor(() => expect(api.apiGet.mock.calls.at(-1)?.[0]).toContain('status=active'));
    fireEvent.click(screen.getByRole('radio', { name: 'filterSuspended' }));
    await screen.findByText('Suspended store one');
    await act(async () =>
      resolveActive(response('/api/v1/admin/stores?page=1&limit=10&status=active'))
    );
    expect(screen.queryByText('Live store 0')).toBeNull();
    expect(screen.getByText('Suspended store one')).toBeTruthy();
  });

  it('shows stores with unavailable owners in both directory views', async () => {
    await start();
    expect(screen.getAllByText('ownerUnavailable')).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'tableView' }));
    expect(await screen.findByText('Live store 0')).toBeTruthy();
    expect(screen.getAllByText('ownerUnavailable').length).toBeGreaterThan(0);
  });
});
