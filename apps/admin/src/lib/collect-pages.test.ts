import { describe, expect, it, vi } from 'vitest';
vi.mock('./api', () => ({ apiGet: vi.fn() }));
import { collectPages, MAX_PAGES, SAFE_PER_PAGE } from './collect-pages';

describe('collectPages', () => {
  it('walks every page with a perPage inside the API cap', async () => {
    const getPage = vi.fn(async (page: number, perPage: number) => ({
      items: [`p${page}/${perPage}`],
      totalPages: 3,
    }));
    expect(await collectPages(getPage)).toEqual(['p1/100', 'p2/100', 'p3/100']);
    expect(getPage.mock.calls.map(c => c[1])).toEqual([
      SAFE_PER_PAGE,
      SAFE_PER_PAGE,
      SAFE_PER_PAGE,
    ]);
    expect(SAFE_PER_PAGE).toBeLessThanOrEqual(100);
  });
  it('is bounded', async () => {
    const getPage = vi.fn(async () => ({ items: ['x'], totalPages: 9999 }));
    await collectPages(getPage);
    expect(getPage).toHaveBeenCalledTimes(MAX_PAGES);
  });
  it('keeps what it has when a page fails', async () => {
    const getPage = vi.fn(async (page: number) =>
      page === 2 ? null : { items: ['a'], totalPages: 5 }
    );
    expect(await collectPages(getPage)).toEqual(['a']);
  });
});
