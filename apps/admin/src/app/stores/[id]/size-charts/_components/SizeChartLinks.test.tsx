// @vitest-environment jsdom
/**
 * Register 3416 (finding 23): a size chart could not be linked from its own page («0 products, 0 categories»). The panel
 * lists categories and finds products; linking writes `sizeChartId` through the existing category / product updates.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../../../../lib/api', () => ({ apiGet, apiPut }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({
  useT: () => (key: string, p?: Record<string, unknown>) =>
    p ? `${key} ${Object.values(p).join(' ')}` : key,
}));

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => confirm }));

import { SizeChartLinks } from './SizeChartLinks';

const NAMES = { 'chart-1': 'Ring sizes', 'chart-2': 'Abaya sizes' };
const categories: Array<{
  id: string;
  name: string;
  nameAr: string;
  sizeChartId?: string | null;
}> = [
  { id: 'c1', name: 'Rings', nameAr: 'خواتم' },
  { id: 'c2', name: 'Bracelets', nameAr: 'اساور' },
];

beforeEach(() => {
  confirm.mockReset().mockResolvedValue(true);
  categories.forEach(c => delete c.sizeChartId);
  apiGet.mockReset().mockImplementation(async (url: string) =>
    url.includes('/categories')
      ? { data: { categories }, error: null }
      : {
          data: { products: [{ id: 'p1', name: 'Signet Ring', nameAr: null, sku: 'SR-1' }] },
          error: null,
        }
  );
  apiPut.mockReset().mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe('SizeChartLinks', () => {
  it('lists the store categories and links the ticked ones to this chart', async () => {
    const onLinked = vi.fn();
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={onLinked} />
    );
    fireEvent.click(await screen.findByLabelText('Rings'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(onLinked).toHaveBeenCalled());
    expect(apiPut).toHaveBeenCalledTimes(1);
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/categories/c1', {
      sizeChartId: 'chart-1',
    });
  });

  it('finds a product by name and links it, sending only sizeChartId', async () => {
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    await screen.findByLabelText('Rings');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'signet' } });
    fireEvent.click(screen.getByRole('button', { name: 'searchButton' }));
    fireEvent.click(await screen.findByLabelText(/Signet Ring/));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/products/p1', {
      sizeChartId: 'chart-1',
    });
    expect(String(apiGet.mock.calls.at(-1)![0])).toContain('search=signet');
  });

  it('nothing ticked: the link button is off and nothing is written', async () => {
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    await screen.findByLabelText('Rings');
    expect((screen.getByRole('button', { name: /linkButton/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('a refused write is named, the others still go through, and the failed one stays ticked', async () => {
    apiPut
      .mockResolvedValueOnce({ data: null, error: { message: 'no' } })
      .mockResolvedValueOnce({ data: {}, error: null });
    const onLinked = vi.fn();
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={onLinked} />
    );
    fireEvent.click(await screen.findByLabelText('Rings'));
    fireEvent.click(screen.getByLabelText('Bracelets'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(apiPut).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Rings') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Bracelets') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('button', { name: 'linkButton 1' })).toBeTruthy();
    expect(onLinked).toHaveBeenCalled();
  });

  it('shows the chart a category already has, and asks before replacing it', async () => {
    categories[0]!.sizeChartId = 'chart-2';
    confirm.mockResolvedValueOnce(false);
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    expect(await screen.findByText(/currentChart Abaya sizes/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Rings'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(apiPut).not.toHaveBeenCalled(); // declined: nothing is replaced
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1)); // accepted the second time
  });

  it('a row without another chart is not asked about, and a linked row says so', async () => {
    categories[1]!.sizeChartId = 'chart-1';
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    expect(await screen.findByText('alreadyThis')).toBeTruthy();
    expect((screen.getByLabelText('Bracelets') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText('Rings'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(confirm).not.toHaveBeenCalled();
  });

  describe('unlink, and link or unlink in bulk (#1524 follow-up)', () => {
    const open = async (onLinked = () => {}) => {
      render(
        <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={onLinked} />
      );
      await screen.findByLabelText('Rings');
    };

    it('unlinks a category that uses this chart: sends null, the row stops saying it uses it', async () => {
      categories[0]!.sizeChartId = 'chart-1';
      const onLinked = vi.fn();
      await open(onLinked);
      expect(screen.getByText('alreadyThis')).toBeTruthy();
      expect((screen.getByLabelText('Rings') as HTMLInputElement).checked).toBe(true);
      expect(
        (screen.getByRole('button', { name: /removeLinkButton/ }) as HTMLButtonElement).disabled
      ).toBe(true);
      fireEvent.click(screen.getByLabelText('Rings'));
      expect(screen.getByText('pendingUnlink')).toBeTruthy();
      expect(apiPut).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /removeLinkButton/ }));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/categories/c1', {
        sizeChartId: null,
      });
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ confirmLabel: 'unlinkLabel' })
      );
      await waitFor(() => expect(screen.queryByText('alreadyThis')).toBeNull());
      expect(onLinked).toHaveBeenCalled();
    });

    it('the unlink button applies only to explicitly unchecked rows that use THIS chart', async () => {
      categories[0]!.sizeChartId = 'chart-1';
      categories[1]!.sizeChartId = 'chart-2';
      await open();
      const unlink = () => screen.getByRole('button', { name: /removeLinkButton/ });
      expect((unlink() as HTMLButtonElement).disabled).toBe(true); // nothing ticked
      fireEvent.click(screen.getByLabelText('Bracelets')); // uses another chart
      expect((unlink() as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByLabelText('Rings'));
      expect(unlink().textContent).toContain('1');
      fireEvent.click(unlink());
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      expect(apiPut.mock.calls[0]![0]).toBe('/api/v1/stores/s1/categories/c1'); // the other chart's row is left alone
    });

    it('select all ticks every category, so one click links them all', async () => {
      await open();
      fireEvent.click(screen.getByTestId('select-all-categories'));
      expect((screen.getByLabelText('Rings') as HTMLInputElement).checked).toBe(true);
      expect((screen.getByLabelText('Bracelets') as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2));
      expect(apiPut.mock.calls.map(c => c[1])).toEqual([
        { sizeChartId: 'chart-1' },
        { sizeChartId: 'chart-1' },
      ]);
    });

    it('clear all, then explicitly unlink: every category on this chart is unlinked in one go', async () => {
      categories[0]!.sizeChartId = 'chart-1';
      categories[1]!.sizeChartId = 'chart-1';
      await open();
      fireEvent.click(screen.getByTestId('select-all-categories'));
      fireEvent.click(screen.getByRole('button', { name: /removeLinkButton/ }));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2));
      expect(apiPut.mock.calls.map(c => c[1])).toEqual([
        { sizeChartId: null },
        { sizeChartId: null },
      ]);
    });

    it('keeps staged edits across product pages without unlinking another chart', async () => {
      apiGet.mockImplementation(async (url: string) => {
        if (url.includes('/categories')) return { data: { categories }, error: null };
        const next = new URL(url, 'https://example.test').searchParams.get('page') === '2';
        return {
          data: {
            products: next
              ? [{ id: 'p2', name: 'Band Ring', sizeChartId: 'chart-2' }]
              : [{ id: 'p1', name: 'Signet Ring', sizeChartId: 'chart-1' }],
            meta: { totalPages: 2 },
          },
          error: null,
        };
      });
      await open();
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ring' } });
      fireEvent.click(screen.getByRole('button', { name: 'searchButton' }));
      const first = (await screen.findByLabelText('Signet Ring')) as HTMLInputElement;
      expect(first.checked).toBe(true);
      fireEvent.click(first);
      fireEvent.click(screen.getByRole('button', { name: 'nextPage' }));
      const second = (await screen.findByLabelText('Band Ring')) as HTMLInputElement;
      expect(second.checked).toBe(false);
      expect((screen.getByLabelText('Signet Ring') as HTMLInputElement).checked).toBe(false);
      fireEvent.click(second);
      confirm.mockResolvedValueOnce(false);
      fireEvent.click(screen.getByRole('button', { name: 'removeLinkButton 1' }));
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(apiPut).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'removeLinkButton 1' }));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/products/p1', { sizeChartId: null });
      expect(second.checked).toBe(true); // addition is still staged, not silently submitted
    });

    it('select all again clears the ticks, and product results can be ticked all at once too', async () => {
      await open();
      const all = screen.getByTestId('select-all-categories');
      fireEvent.click(all);
      fireEvent.click(all);
      expect((screen.getByLabelText('Rings') as HTMLInputElement).checked).toBe(false);
      apiGet.mockImplementation(async (url: string) =>
        url.includes('/categories')
          ? { data: { categories }, error: null }
          : {
              data: {
                products: [
                  { id: 'p1', name: 'Signet Ring', nameAr: null, sku: 'SR-1' },
                  { id: 'p2', name: 'Band Ring', nameAr: null, sku: 'BR-2' },
                ],
              },
              error: null,
            }
      );
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ring' } });
      fireEvent.click(screen.getByRole('button', { name: 'searchButton' }));
      fireEvent.click(await screen.findByTestId('select-all-products'));
      expect((screen.getByLabelText('Signet Ring (SR-1)') as HTMLInputElement).checked).toBe(true);
      expect((screen.getByLabelText('Band Ring (BR-2)') as HTMLInputElement).checked).toBe(true);
    });
  });

  // #1524 review (non-blocking 4): the API allows 30 writes a minute. 40 ticked rows must all go through: paced, with a
  // progress line, and a 429 waits and retries instead of failing the row.
  describe('many rows at once respect the write limit', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `m${i}`,
      name: `Cat ${i}`,
      nameAr: null,
    }));
    const stamps: number[] = [];
    const run = async (ms: number) => {
      for (let waited = 0; waited < ms; waited += 1000) await vi.advanceTimersByTimeAsync(1000);
    };
    afterEach(() => vi.useRealTimers());

    const openMany = async () => {
      apiGet.mockImplementation(async (url: string) =>
        url.includes('/categories')
          ? { data: { categories: many }, error: null }
          : { data: { products: [] }, error: null }
      );
      render(
        <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
      );
      await screen.findByLabelText('Cat 0');
      fireEvent.click(screen.getByTestId('select-all-categories'));
      vi.useFakeTimers();
      stamps.length = 0;
    };

    it('40 rows all link, never more than 24 writes in any minute, with a progress line', async () => {
      apiPut.mockImplementation(async () => {
        stamps.push(Date.now());
        return { data: {}, error: null };
      });
      await openMany();
      fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
      await vi.advanceTimersByTimeAsync(0);
      // the writes are instant here, so the 25th row is already waiting for room: progress says how far it got
      expect(screen.getByRole('status').textContent).toBe('waiting 24 40');
      expect(stamps).toHaveLength(24);
      await run(180_000);
      expect(stamps).toHaveLength(40);
      for (const s of stamps)
        expect(stamps.filter(x => x >= s && x < s + 60_000).length).toBeLessThanOrEqual(24);
      expect(screen.getByRole('status').textContent).toBe('linked 40');
    });

    it('a 429 waits and tries the same row again instead of failing it', async () => {
      let first = true;
      apiPut.mockImplementation(async () => {
        if (first) {
          first = false;
          return { data: null, error: { code: 'RATE_LIMITED', status: 429, message: 'slow' } };
        }
        return { data: {}, error: null };
      });
      await openMany();
      fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
      await run(180_000);
      expect(apiPut.mock.calls.length).toBe(41); // 40 rows + the one retry
      expect(screen.getByRole('status').textContent).toBe('linked 40');
    });
  });

  it('a failed product search says it failed, not "No product found"', async () => {
    apiGet.mockImplementation(async (url: string) =>
      url.includes('/categories')
        ? { data: { categories }, error: null }
        : { data: null, error: { message: 'boom' } }
    );
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    await screen.findByLabelText('Rings');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ring' } });
    fireEvent.click(screen.getByRole('button', { name: 'searchButton' }));
    expect(await screen.findByText('searchFailed')).toBeTruthy();
    expect(screen.queryByText('noProducts')).toBeNull();
  });

  it('the ticks are locked while the writes run', async () => {
    let release!: (v: unknown) => void;
    apiPut.mockImplementation(() => new Promise(r => (release = r)));
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    fireEvent.click(await screen.findByLabelText('Rings'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('Bracelets') as HTMLInputElement).disabled).toBe(true)
    );
    expect((screen.getByLabelText('Rings') as HTMLInputElement).disabled).toBe(true);
    release({ data: {}, error: null });
    await waitFor(() =>
      expect((screen.getByLabelText('Bracelets') as HTMLInputElement).disabled).toBe(false)
    );
  });

  it('a panel that unmounts mid-loop clears the page flag (it would stay locked for good)', async () => {
    apiPut.mockImplementation(() => new Promise(() => undefined)); // never answers
    const onWriting = vi.fn();
    const { unmount } = render(
      <SizeChartLinks
        storeId="s1"
        chartId="chart-1"
        chartNames={NAMES}
        onLinked={() => {}}
        onWriting={onWriting}
      />
    );
    fireEvent.click(await screen.findByLabelText('Rings'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(onWriting).toHaveBeenLastCalledWith(true));
    unmount();
    expect(onWriting).toHaveBeenLastCalledWith(false);
  });

  it('every row is a 44 px tap target', async () => {
    render(
      <SizeChartLinks storeId="s1" chartId="chart-1" chartNames={NAMES} onLinked={() => {}} />
    );
    const box = await screen.findByLabelText('Rings');
    expect(box.closest('label')!.className).toContain('min-h-11');
  });
});
