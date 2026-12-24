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
// Only the row actions are drawn, so the edit button can be pressed.
vi.mock('@/components/mobile/DataTable', () => ({
  DataTable: ({
    rows,
    columns,
  }: {
    rows: unknown[];
    columns: Array<{ cell: (row: unknown) => React.ReactNode }>;
  }) => (
    <div>
      {rows.map((row, i) => (
        <div key={i}>{columns.at(-1)!.cell(row)}</div>
      ))}
    </div>
  ),
}));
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

describe('bundle editor: a failed stock read', () => {
  it('says so and does not open the editor on a stock of zero', async () => {
    const bundle = { id: 'b1', name: 'Kit', isActive: true };
    const detail = {
      ...bundle,
      pricingType: 'fixed',
      pricingValue: 0,
      lines: [],
      items: [
        { id: 'i1', productId: 'p1', variantId: null, quantity: 1, product: { name: 'Cup' } },
      ],
    };
    vi.mocked(apiGet).mockImplementation((async (url: string) => {
      if (url.includes('/products?ids=')) return { data: null, error: { message: 'no stock' } };
      if (url.endsWith('/bundles/b1')) return { data: { bundle: detail }, error: null };
      return { data: { bundles: [bundle] }, error: null };
    }) as never);
    render(<BundlesPage />);
    fireEvent.click(await screen.findByText(ar.bundles.page.edit));
    expect(await screen.findByText('no stock')).toBeTruthy();
    expect(screen.queryByText(ar.bundles.page.editTitle)).toBeNull();
  });
});
