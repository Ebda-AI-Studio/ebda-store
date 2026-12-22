// @vitest-environment jsdom
/** A failed list request is an error with "try again", never "you have none". */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import ar from '@/i18n/messages/ar.json';
import { apiGet } from '../../../../lib/api';

const lookup = (o: unknown, path: string) =>
  path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o) as string;
// A STABLE `t` per namespace: the page's fetch effect depends on it.
const tCache = new Map<string, (k: string) => string>();
vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => {
    if (!tCache.has(ns)) tCache.set(ns, (k: string) => lookup(ar, `${ns}.${k}`) ?? `${ns}.${k}`);
    return tCache.get(ns)!;
  },
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../hooks/useRequireFeature', () => ({
  useRequireFeature: () => ({ gate: null }),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('./_components/BundleItemPicker', () => ({ BundleItemPicker: () => null }));
vi.mock('@/components/mobile/DataTable', () => ({ DataTable: () => null }));
vi.mock('../../../../lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));

import BundlesPage from './page';

afterEach(cleanup);

describe('bundles list: a failed request', () => {
  it('shows the error with a retry that loads again, not the empty text', async () => {
    vi.mocked(apiGet).mockResolvedValue({ data: null, error: { message: 'boom' } } as never);
    render(<BundlesPage />);
    expect(await screen.findByText('boom')).toBeTruthy();
    expect(screen.queryByText(ar.bundles.page.emptyTitle)).toBeNull();

    vi.mocked(apiGet).mockResolvedValue({ data: { bundles: [] }, error: null } as never);
    fireEvent.click(screen.getByText(ar.components.errorState.defaultRetry));
    expect(await screen.findByText(ar.bundles.page.emptyTitle)).toBeTruthy();
  });
});
