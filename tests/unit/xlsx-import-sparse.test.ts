/**
 * COST-LIMITS-1216: the xlsx import reads only the rows that exist and refuses a sheet whose row span or header width is out of proportion with
 * what a product list needs, so a small file cannot cost a loop over a million row numbers. Row numbers in row errors stay the sheet's own.
 */
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  XLSX_IMPORT_MAX_COLUMNS,
  XLSX_IMPORT_MAX_ROW_SPAN,
  xlsxBufferToImportCsv,
} from '../../apps/api/src/services/xlsx-import';

const toBuffer = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer());

describe('xlsx import: sparse and oversized sheets', () => {
  it('a small file with one cell far below the data is refused quickly, by its row span', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('products');
    ws.addRow(['name', 'sku', 'price']);
    ws.addRow(['Lamp', 'L1', '10']);
    ws.getCell(XLSX_IMPORT_MAX_ROW_SPAN + 5, 1).value = 'x';
    const buf = await toBuffer(wb);
    expect(buf.length).toBeLessThan(20_000);
    const started = Date.now();
    await expect(xlsxBufferToImportCsv(buf)).rejects.toMatchObject({
      statusCode: 413,
      code: 'XLSX_SHEET_TOO_LARGE',
    });
    expect(Date.now() - started).toBeLessThan(2000);
  }, 30_000);

  it('a header row wider than any product sheet is refused by its width', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('products');
    const header = Array.from({ length: XLSX_IMPORT_MAX_COLUMNS + 5 }, (_, i) => `c${i}`);
    ws.addRow(header);
    ws.addRow(header.map(() => 'v'));
    await expect(xlsxBufferToImportCsv(await toBuffer(wb))).rejects.toMatchObject({
      statusCode: 413,
      code: 'XLSX_SHEET_TOO_LARGE',
    });
  }, 30_000);

  it('rows with gaps inside the span import, and a bad price names the sheet`s own row number', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('products');
    ws.addRow(['name', 'sku', 'price']);
    ws.getRow(2).values = ['Lamp', 'L1', '10'];
    ws.getRow(40).values = ['Chair', 'C1', '1.234']; // three decimals: refused, on ITS row
    ws.getRow(300).values = ['Desk', 'D1', '25'];
    const csv = await xlsxBufferToImportCsv(await toBuffer(wb));
    expect(csv).toContain('Lamp');
    expect(csv).toContain('Desk');
    expect(csv).toMatch(/Chair[^\n]*,40,[^\n]+/); // sourceRow 40, then its error
    expect(csv).toMatch(/Desk[^\n]*,300,/);
  }, 30_000);
});
