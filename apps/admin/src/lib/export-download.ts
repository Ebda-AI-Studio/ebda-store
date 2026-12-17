/**
 * Blob downloads of an export. The server names a partial file ("...-first-10000-rows.xlsx") and sets `X-Export-Truncated` / `X-Export-Row-Limit`
 * (api lib/exports/truncation.ts); the admin keeps the server's file name and tells the merchant the file is not complete, so a capped export is
 * never mistaken for the full list (COST-LIMITS-1216).
 */
// pq-allow(unused-export): the return type of saveExportResponse
export type DownloadedExport = {
  /** The server's file name, or the fallback when the response names none. */
  filename: string;
  /** The row ceiling when the file is partial, else null. */
  truncatedAt: number | null;
};

// pq-allow(unused-export): asserted by tests/unit/admin-export-truncation.test.tsx
export function exportFilenameOf(res: Pick<Response, 'headers'>, fallback: string): string {
  const cd = res.headers.get('content-disposition') ?? '';
  const match = cd.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? fallback;
}

export function exportTruncatedAt(res: Pick<Response, 'headers'>): number | null {
  if (res.headers.get('x-export-truncated') !== 'true') return null;
  const n = Number(res.headers.get('x-export-row-limit'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Save a response body as a file under the server's name; says whether the file is partial. */
export async function saveExportResponse(
  res: Response,
  fallbackName: string
): Promise<DownloadedExport> {
  const filename = exportFilenameOf(res, fallbackName);
  const truncatedAt = exportTruncatedAt(res);
  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
  return { filename, truncatedAt };
}
