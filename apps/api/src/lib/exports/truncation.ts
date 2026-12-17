import type { Response } from 'express';

/**
 * COST-LIMITS-1216: an export that hit its row ceiling must SAY so. The ceiling protects the Worker (memory and CPU on a very large store); the
 * file it produces must never look complete. A product or subscriber file is re-importable, so no note row is written into it (a "NOTE" row
 * would become a product on re-import). The truncation is carried by:
 *  - the file name (`...-first-10000-rows`), which the merchant sees in the download;
 *  - the response headers `X-Export-Truncated: true` and `X-Export-Row-Limit: <cap>` (exposed to the browser).
 * Order exports keep their own in-sheet NOTE row (they are not re-imported).
 */
export const EXPORT_PRODUCTS_MAX_ROWS = 10_000;

/** `rows` is what the query returned for `cap + 1`: true when there were more than `cap` (and the caller slices to `cap`). */
export const isTruncated = (fetched: number, cap: number): boolean => fetched > cap;

export function markExportTruncated(res: Response, cap: number): void {
  res.setHeader('X-Export-Truncated', 'true');
  res.setHeader('X-Export-Row-Limit', String(cap));
  const prev = res.getHeader('Access-Control-Expose-Headers');
  const add = 'X-Export-Truncated, X-Export-Row-Limit';
  res.setHeader('Access-Control-Expose-Headers', prev ? `${String(prev)}, ${add}` : add);
}

/** `products-s1-2026-12-17.xlsx` -> `products-s1-2026-12-17-first-10000-rows.xlsx` when truncated. */
export function exportFilename(name: string, truncated: boolean, cap: number): string {
  if (!truncated) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  return `${base}-first-${cap}-rows${ext}`;
}
