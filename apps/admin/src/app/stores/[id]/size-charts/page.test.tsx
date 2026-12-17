// @vitest-environment jsdom
/**
 * #1524 review (finding 4): linking many rows takes over a minute (paced writes). While the writes run the panel cannot be
 * closed (its progress and failures would vanish), leaving the page warns, and a second chart cannot start its own loop.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../../../lib/api', () => ({
  apiGet,
  apiPut,
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
// one stable function: the page refetches whenever `t` changes
const { t, confirm } = vi.hoisted(() => ({
  t: (key: string, p?: Record<string, unknown>) =>
    p ? `${key} ${Object.values(p).join(' ')}` : key,
  confirm: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => t }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => confirm }));

import SizeChartsPage from './page';
import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';

const chart = (id: string, name: string) => ({
  id,
  name,
  nameAr: name,
  unit: 'cm',
  columns: ['A'],
  rows: [{ label: 'S', values: ['1'] }],
  note: '',
  noteAr: '',
  _count: { products: 0, categories: 0 },
});

beforeEach(() => {
  apiGet.mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith('/size-charts')) {
      return { data: { sizeCharts: [chart('c1', 'Rings'), chart('c2', 'Abayas')] }, error: null };
    }
    if (url.includes('/categories')) {
      return { data: { categories: [{ id: 'k1', name: 'Rings', nameAr: 'خواتم' }] }, error: null };
    }
    return { data: { products: [] }, error: null };
  });
  apiPut.mockReset();
});
afterEach(cleanup);

describe('size chart page while links are being written', () => {
  it('cannot close the panel, warns on leaving, and a second chart cannot start', async () => {
    let release!: (v: unknown) => void;
    apiPut.mockImplementation(() => new Promise(r => (release = r)));
    render(<SizeChartsPage />);
    const toggle1 = await screen.findByTestId('link-chart-c1');
    fireEvent.click(toggle1);
    fireEvent.click(await screen.findByLabelText('Rings'));
    expect(hasUnsavedChanges()).toBe(false); // nothing is running yet
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));

    await waitFor(() => expect(hasUnsavedChanges()).toBe(true)); // leaving now warns
    expect((screen.getByTestId('link-chart-c1') as HTMLButtonElement).disabled).toBe(true); // cannot close
    expect((screen.getByTestId('link-chart-c2') as HTMLButtonElement).disabled).toBe(true); // no second loop
    fireEvent.click(screen.getByTestId('link-chart-c2'));
    expect(screen.queryAllByLabelText('Rings').length).toBe(1); // still only the first chart's panel
    // a chart cannot be deleted while links are being written to it (or to any chart)
    const deletes = screen.getAllByRole('button', { name: 'delete' }) as HTMLButtonElement[];
    expect(deletes.length).toBe(2);
    expect(deletes.every(b => b.disabled)).toBe(true);
    fireEvent.click(deletes[0]!);
    expect(confirm).not.toHaveBeenCalled();

    release({ data: {}, error: null });
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false));
    expect((screen.getByTestId('link-chart-c1') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('link-chart-c2') as HTMLButtonElement).disabled).toBe(false);
  });
});
