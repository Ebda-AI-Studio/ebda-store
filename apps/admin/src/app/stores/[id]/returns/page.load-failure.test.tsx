// @vitest-environment jsdom
/** A failed list request is an error with "try again", never an empty list. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('@ebda/ui', async original => ({
  ...(await original<typeof import('@ebda/ui')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ gate: null }),
}));
vi.mock('../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => false, isLoading: false }),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('./_components/ReturnsTable', () => ({ ReturnsTable: () => <p>table</p> }));
vi.mock('./_components/StatsGrid', () => ({ StatsGrid: () => null }));
vi.mock('./_components/ReturnStatusFilter', () => ({ ReturnStatusFilter: () => null }));
vi.mock('./_components/ReturnDetailsDrawer', () => ({ ReturnDetailsDrawer: () => null }));
vi.mock('./_components/NewReturnModal', () => ({ NewReturnModal: () => null }));
vi.mock('./_components/RejectReasonModal', () => ({ RejectReasonModal: () => null }));
vi.mock('./_components/RefundMethodModal', () => ({ RefundMethodModal: () => null }));
vi.mock('../../../../lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

import ReturnsPage from './page';

afterEach(cleanup);

describe('returns list: a failed request', () => {
  it('shows the error with a retry that loads again, not the table', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    render(<ReturnsPage />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText('table')).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({
      data: { returns: [], meta: { page: 1, limit: 20, total: 0, totalPages: 1 }, stats: null },
      error: null,
    } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText('table')).toBeTruthy();
  });
});
