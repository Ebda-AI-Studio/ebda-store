import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { barcodeField } from '../product-payload';
import { ERROR_AR, ERROR_EN } from '../error-messages';

describe('barcodeField', () => {
  it('create: a typed barcode is sent, trimmed', () => {
    expect(barcodeField('  6223001234567 ', undefined, 'create')).toEqual({
      barcode: '6223001234567',
    });
  });
  it('create: empty is omitted so the API can auto-generate', () => {
    expect(barcodeField('   ', undefined, 'create')).toEqual({});
  });
  it('update: unchanged is omitted (never clobbers an auto-generated code)', () => {
    expect(barcodeField('6223001234567', '6223001234567', 'update')).toEqual({});
    expect(barcodeField('', null, 'update')).toEqual({});
  });
  it('update: emptied sends null to clear, changed sends the new code', () => {
    expect(barcodeField('', '6223001234567', 'update')).toEqual({ barcode: null });
    expect(barcodeField('4006381333931', '6223001234567', 'update')).toEqual({
      barcode: '4006381333931',
    });
  });
});

describe('barcode error copy', () => {
  it.each(['BARCODE_IN_USE', 'BARCODE_INVALID'])('%s has ar and en text', code => {
    expect(ERROR_AR[code]).toMatch(/[؀-ۿ]/);
    expect(ERROR_EN[code]).toBeTruthy();
  });
});

describe('the variants form lets a merchant set the barcode the scan page looks up', () => {
  it('renders a barcode input and sends it through barcodeField', () => {
    const src = readFileSync(
      resolve(
        __dirname,
        '../../app/stores/[id]/products/[productId]/variants/_components/SimpleVariantsForm.tsx'
      ),
      'utf8'
    );
    expect(src).toContain("t('colBarcode')");
    expect(src).toContain('...barcodeField(row.barcode, row.barcodeLoaded');
  });
});
