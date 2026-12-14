import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ apiGet }));
import { collectOpenStockFlags } from './collect-pages';

const page = (n: number, totalPages: number) => ({
  data: { data: [{ productId: `p${n}` }], meta: { totalPages } },
});

beforeEach(() => apiGet.mockReset());

describe('collectOpenStockFlags', () => {
  it('walks every page, each request inside the API perPage cap (100)', async () => {
    apiGet.mockImplementation(async (url: string) =>
      page(Number(/&page=(\d+)/.exec(url)?.[1] ?? 0), 3)
    );
    expect(await collectOpenStockFlags('s1', 'reorder-suggestions')).toEqual([
      { productId: 'p1' },
      { productId: 'p2' },
      { productId: 'p3' },
    ]);
    for (const [url] of apiGet.mock.calls) {
      expect(Number(/perPage=(\d+)/.exec(url)![1])).toBeLessThanOrEqual(100);
      expect(url).toContain('/stock/reorder-suggestions?status=open');
    }
  });
  it('is bounded to 10 pages', async () => {
    apiGet.mockResolvedValue(page(1, 9999));
    await collectOpenStockFlags('s1', 'deadstock-flags');
    expect(apiGet).toHaveBeenCalledTimes(10);
  });
  it('keeps what it has when a page fails', async () => {
    apiGet.mockResolvedValueOnce(page(1, 5)).mockResolvedValueOnce({ data: null });
    expect(await collectOpenStockFlags('s1', 'deadstock-flags')).toEqual([{ productId: 'p1' }]);
  });
});
