/**
 * COST-LIMITS-1216: row ceilings on exports and imports. An export past its ceiling must SAY it is partial (file name + headers), an xlsx import past
 * its ceiling is refused whole. Each case fails when the ceiling or the truncation marker is removed.
 */
import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ total: 0, taken: 0, searchHits: 0 }));
vi.mock('../../apps/api/src/services/product-search.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../apps/api/src/services/product-search.service')>()),
  searchProductIds: async () => Array.from({ length: h.searchHits }, (_, i) => `p${i}`),
}));
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    product: {
      findMany: async ({ take }: { take: number }) => {
        h.taken = take;
        return Array.from({ length: Math.min(take, h.total) }, (_, i) => ({
          id: `p${i}`,
          name: `Product ${i}`,
          slug: `product-${i}`,
          price: 1000,
          inventory: 1,
          status: 'active',
          images: [],
          categories: [],
          tags: [],
          variants: [],
        }));
      },
    },
  }),
  storeWriter: async () => ({}),
  storeMoney: async () => ({}),
}));
vi.mock('../../apps/api/src/lib/search/reindex', () => ({
  requestStoreReindex: async () => undefined,
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { PRODUCT_SEARCH_MAX_LIMIT } from '../../apps/api/src/services/product-search.service';
import { BulkService, exportSearchIds } from '../../apps/api/src/services/bulk.service';
import {
  xlsxBufferToImportCsv,
  XLSX_IMPORT_MAX_ROWS,
} from '../../apps/api/src/services/xlsx-import';
import {
  EXPORT_PRODUCTS_MAX_ROWS,
  exportFilename,
  isTruncated,
  markExportTruncated,
} from '../../apps/api/src/lib/exports/truncation';

describe('truncation marker', () => {
  it('one row past the ceiling is truncated; exactly the ceiling is not', () => {
    expect(isTruncated(EXPORT_PRODUCTS_MAX_ROWS + 1, EXPORT_PRODUCTS_MAX_ROWS)).toBe(true);
    expect(isTruncated(EXPORT_PRODUCTS_MAX_ROWS, EXPORT_PRODUCTS_MAX_ROWS)).toBe(false);
  });
  it('a partial file is named as partial; a complete one keeps its name', () => {
    expect(exportFilename('products-s1-2026-12-17.xlsx', true, 10000)).toBe(
      'products-s1-2026-12-17-first-10000-rows.xlsx'
    );
    expect(exportFilename('products-s1-2026-12-17.xlsx', false, 10000)).toBe(
      'products-s1-2026-12-17.xlsx'
    );
  });
  it('the headers are set and exposed to the browser', () => {
    const headers: Record<string, string> = {};
    const res: any = {
      setHeader: (k: string, v: string) => (headers[k] = v),
      getHeader: (k: string) => headers[k],
    };
    markExportTruncated(res, 10000);
    expect(headers['X-Export-Truncated']).toBe('true');
    expect(headers['X-Export-Row-Limit']).toBe('10000');
    expect(headers['Access-Control-Expose-Headers']).toContain('X-Export-Truncated');
  });
});

describe('product CSV export', () => {
  it('a store with more products than the ceiling: the file holds the ceiling and the caller is told it is partial', async () => {
    h.total = EXPORT_PRODUCTS_MAX_ROWS + 50;
    const onTruncated = vi.fn();
    const csv = await BulkService.exportProducts('s1', { onTruncated });
    expect(h.taken).toBe(EXPORT_PRODUCTS_MAX_ROWS + 1);
    expect(onTruncated).toHaveBeenCalledWith(EXPORT_PRODUCTS_MAX_ROWS);
    expect(csv.trim().split('\n').length).toBe(EXPORT_PRODUCTS_MAX_ROWS + 1); // header + ceiling rows
  });
  it('a search that hit the search ceiling cannot prove the file is complete: the caller is told it may be partial', async () => {
    h.total = 20; // the search returned only its capped id list, so the row check alone never sees "one past"
    h.searchHits = PRODUCT_SEARCH_MAX_LIMIT;
    const onTruncated = vi.fn();
    await BulkService.exportProducts('s1', { search: 'lamp', onTruncated });
    expect(onTruncated).toHaveBeenCalledWith(PRODUCT_SEARCH_MAX_LIMIT);
  });
  it('the xlsx route and the csv export share ONE search-ids helper that flags a capped search', async () => {
    h.searchHits = PRODUCT_SEARCH_MAX_LIMIT;
    expect(await exportSearchIds('s1', 'lamp', false)).toMatchObject({ capped: true });
    h.searchHits = 3;
    const small = await exportSearchIds('s1', 'lamp', false);
    expect(small).toMatchObject({ capped: false });
    expect(small.ids).toHaveLength(3);
    // nothing else may call the search with the export ceiling and present the result as complete
    const read = (p: string) => readFileSync(join(__dirname, '../../apps/api/src', p), 'utf8');
    const route = read('routes/bulk.routes.ts');
    expect(route).toContain('exportSearchIds(');
    expect(route).not.toContain('searchProductIds(');
    expect(route).toMatch(/capped \|\| isTruncated\(/);
    expect(read('services/bulk.service.ts')).toContain('exportSearchIds(');
  });
  it('a search with fewer hits than its ceiling says nothing', async () => {
    h.total = 20;
    h.searchHits = 20;
    const onTruncated = vi.fn();
    await BulkService.exportProducts('s1', { search: 'lamp', onTruncated });
    expect(onTruncated).not.toHaveBeenCalled();
  });
  it('a store at or under the ceiling is complete and says nothing', async () => {
    h.total = 5;
    const onTruncated = vi.fn();
    await BulkService.exportProducts('s1', { onTruncated });
    expect(onTruncated).not.toHaveBeenCalled();
  });
});

describe('xlsx import row ceiling', () => {
  const book = async (rows: number) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('products');
    ws.addRow(['name', 'sku', 'price']);
    for (let i = 0; i < rows; i++) ws.addRow([`Item ${i}`, `S${i}`, '1.5']);
    return Buffer.from(await wb.xlsx.writeBuffer());
  };
  it('a file past the ceiling is refused whole with 413 XLSX_TOO_MANY_ROWS', async () => {
    const buf = await book(XLSX_IMPORT_MAX_ROWS + 1);
    await expect(xlsxBufferToImportCsv(buf)).rejects.toMatchObject({
      statusCode: 413,
      code: 'XLSX_TOO_MANY_ROWS',
    });
  }, 60_000);
  it('the refusal carries its text in both languages for the admin (details.messageAr / messageEn)', async () => {
    const buf = await book(XLSX_IMPORT_MAX_ROWS + 1);
    const err = await xlsxBufferToImportCsv(buf).catch(e => e);
    expect(err.details.messageEn).toContain(String(XLSX_IMPORT_MAX_ROWS));
    expect(err.details.messageAr).toMatch(/[؀-ۿ]/);
    expect(err.details.messageAr).toContain(String(XLSX_IMPORT_MAX_ROWS));
  }, 60_000);
  it('a normal file imports as before', async () => {
    const csv = await xlsxBufferToImportCsv(await book(3));
    expect(csv.trim().split('\n')).toHaveLength(4);
  });
});
