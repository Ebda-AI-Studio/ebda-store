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

import { SizeChartLinks } from './SizeChartLinks';

const categories = [
  { id: 'c1', name: 'Rings', nameAr: 'خواتم' },
  { id: 'c2', name: 'Bracelets', nameAr: 'اساور' },
];

beforeEach(() => {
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
    render(<SizeChartLinks storeId="s1" chartId="chart-1" onLinked={onLinked} />);
    fireEvent.click(await screen.findByLabelText('Rings'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    await waitFor(() => expect(onLinked).toHaveBeenCalled());
    expect(apiPut).toHaveBeenCalledTimes(1);
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/categories/c1', {
      sizeChartId: 'chart-1',
    });
  });

  it('finds a product by name and links it, sending only sizeChartId', async () => {
    render(<SizeChartLinks storeId="s1" chartId="chart-1" onLinked={() => {}} />);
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
    render(<SizeChartLinks storeId="s1" chartId="chart-1" onLinked={() => {}} />);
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
    render(<SizeChartLinks storeId="s1" chartId="chart-1" onLinked={onLinked} />);
    fireEvent.click(await screen.findByLabelText('Rings'));
    fireEvent.click(screen.getByLabelText('Bracelets'));
    fireEvent.click(screen.getByRole('button', { name: /linkButton/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(apiPut).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Rings') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Bracelets') as HTMLInputElement).checked).toBe(false);
    expect(onLinked).toHaveBeenCalled();
  });

  it('every row is a 44 px tap target', async () => {
    render(<SizeChartLinks storeId="s1" chartId="chart-1" onLinked={() => {}} />);
    const box = await screen.findByLabelText('Rings');
    expect(box.closest('label')!.className).toContain('min-h-11');
  });
});
