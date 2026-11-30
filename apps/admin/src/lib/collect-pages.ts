/**
 * Walk a paginated list route page by page (bounded) and return every row.
 *
 * Why this exists: list routes cap `perPage` (the smart-layer routes at 100) and answer 422 above it,
 * so a single oversized `perPage` call never returns data (register 2026-11-30: the inventory reorder /
 * dead-stock badges never showed). Callers that need "all open rows" page through with this helper;
 * `tests/unit/list-page-size-cap.test.ts` bans a literal page size above the route's real cap.
 */
import { apiGet } from './api';

/** The smallest `perPage` cap any list route enforces (smart-layer: `.max(100)`). */
export const SAFE_PER_PAGE = 100;
/** Upper bound on requests per walk: 10 x 100 = 1000 rows, then the walk stops (decorative lists only). */
export const MAX_PAGES = 10;

export interface PageResult<T> {
  items: T[];
  totalPages: number;
}

export async function collectPages<T>(
  getPage: (page: number, perPage: number) => Promise<PageResult<T> | null>,
  maxPages: number = MAX_PAGES
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await getPage(page, SAFE_PER_PAGE);
    if (!res) break; // a failed page ends the walk; what we already have is still correct
    all.push(...res.items);
    if (page >= res.totalPages || res.items.length === 0) break;
  }
  return all;
}

/** Every open row of a smart-layer stock list (`reorder-suggestions` | `deadstock-flags`), as product ids. */
export function collectOpenStockFlags(
  storeId: string,
  kind: 'reorder-suggestions' | 'deadstock-flags'
): Promise<Array<{ productId: string }>> {
  return collectPages(async (page, perPage) => {
    const { data } = await apiGet<{
      data: Array<{ productId: string }>;
      meta?: { totalPages?: number };
    }>(`/api/v1/stores/${storeId}/stock/${kind}?status=open&perPage=${perPage}&page=${page}`);
    if (!data?.data) return null;
    return { items: data.data, totalPages: data.meta?.totalPages ?? 1 };
  });
}
