// @vitest-environment jsdom
/** A store archive that failed to load is an error with "try again", never "no documents". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ storeId: 's1' }) }));
vi.mock('../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../components/RequireSuperAdmin', () => ({
  RequireSuperAdmin: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../../../components/SearchInput', () => ({ SearchInput: () => null }));
vi.mock('../../../components/fiscal/FiscalDocumentsTable', () => ({
  FiscalDocumentsTable: () => <p>table</p>,
}));
vi.mock('../../../lib/api', () => ({ apiGet: vi.fn() }));

import TaxArchiveStorePage from './page';

afterEach(cleanup);

describe('store tax archive: a failed request', () => {
  it('shows the error with a retry, not an empty table', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    render(<TaxArchiveStorePage />);
    expect(await screen.findByText(ar.taxArchive.loadFailed)).toBeTruthy();
    expect(screen.queryByText('table')).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({
      data: { documents: [], nextCursor: null },
      error: null,
    } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText('table')).toBeTruthy();
  });
});
