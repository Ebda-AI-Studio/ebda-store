// @vitest-environment jsdom
/**
 * The super-admin tax archive lists EVERY store: the API answers in pages, the screen loads them all, and when a part is
 * missing it says so instead of showing a shorter list.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../lib/api', () => ({ apiGet }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../components/RequireSuperAdmin', () => ({
  RequireSuperAdmin: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../i18n/useT', () => {
  const t = (key: string) => key;
  return { useT: () => t };
});
vi.mock('@ebda/ui', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

import TaxArchivePage from './page';

const store = (name: string) => ({
  storeId: `id-${name}`,
  storeName: name,
  documentCount: 3,
  lastIssuedAt: null,
  storeExists: true,
  summary: null,
});
const page = (names: string[], nextCursor: string | null, unreadable = 0) => ({
  data: { stores: names.map(store), nextCursor, unreadable },
  error: null,
});
const failed = { data: null, error: { code: 'X', message: 'boom', status: 500 } };
const cursorOf = (call: number) =>
  new URL(String(apiGet.mock.calls[call][0]), 'https://x.test').searchParams.get('cursor');

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('super-admin tax archive page', () => {
  it('loads every page of stores and shows no warning', async () => {
    apiGet
      .mockResolvedValueOnce(page(['Alpha'], '200_a'))
      .mockResolvedValueOnce(page(['Beta'], '100_b'))
      .mockResolvedValueOnce(page(['Gamma'], null));
    render(<TaxArchivePage />);

    expect(await screen.findByText('Gamma')).toBeTruthy();
    expect(screen.getByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    expect([0, 1, 2].map(cursorOf)).toEqual([null, '200_a', '100_b']);
    expect(apiGet).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says the list is not complete when a store did not answer', async () => {
    apiGet
      .mockResolvedValueOnce(page(['Alpha'], '200_a', 1))
      .mockResolvedValueOnce(page(['Beta'], null));
    render(<TaxArchivePage />);

    expect(await screen.findByText('Beta')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('incomplete');
  });

  it('calls only a deleted store deleted, not a live store without totals', async () => {
    // the totals column is a desktop column (phone cards leave it out), so this test needs the wide layout
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    apiGet.mockResolvedValueOnce(page(['Alpha'], null, 1));
    render(<TaxArchivePage />);
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(screen.getByText('columns.periodTotals')).toBeTruthy();
    expect(screen.queryAllByText('noLiveData')).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toBe('incomplete');
    cleanup();

    apiGet.mockResolvedValueOnce({
      data: { stores: [{ ...store('Gone'), storeExists: false }], nextCursor: null, unreadable: 0 },
      error: null,
    });
    render(<TaxArchivePage />);
    expect(await screen.findByText('Gone')).toBeTruthy();
    expect(screen.queryAllByText('noLiveData').length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the stores it has and says so when a later page fails', async () => {
    apiGet.mockResolvedValueOnce(page(['Alpha'], '200_a')).mockResolvedValueOnce(failed);
    render(<TaxArchivePage />);

    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('incomplete');
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('shows the load error, not an empty archive, when the first page fails', async () => {
    apiGet.mockResolvedValueOnce(failed);
    render(<TaxArchivePage />);

    expect((await screen.findByRole('alert')).textContent).toBe('loadFailed');
    expect(screen.queryByText('empty')).toBeNull();
  });

  it('drops the pages of the period that was left', async () => {
    let answerOld: (value: unknown) => void = () => {};
    apiGet
      .mockReturnValueOnce(new Promise(resolve => (answerOld = resolve)))
      .mockResolvedValueOnce(page(['Beta'], null));
    render(<TaxArchivePage />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'lastMonth' } });
    expect(await screen.findByText('Beta')).toBeTruthy();

    answerOld(page(['Alpha'], '200_a'));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});
