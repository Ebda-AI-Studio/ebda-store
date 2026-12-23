import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { RECEIPT_BARCODE_SHAPES, registerBarcodeShapes, renderBarcodeSvg } from '@ebda/shared';
import { BARKOD_SHAPE_DATA } from '../../../packages/shared/src/barcode/shapes.generated';
import { renderBarcodePng } from '../../../apps/api/src/lib/barcode-png/render';
import {
  OUT_PATH,
  renderBarcodeShapesModule,
} from '../../../scripts/gen-barcode-shapes-module.mjs';
// Recorded from the code BEFORE the outlines left the main script (row 3841): every shape and plain, two order numbers.
import golden from '../fixtures/barcode-render-golden.json';

const VALUES = ['ORD-10042', 'EB-20261223-000123'];
const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex').slice(0, 16);
/** The PNG's raw rows: the compressed bytes may differ between zlib versions, the picture may not. */
function pixels(png: Uint8Array) {
  const b = Buffer.from(png);
  const idat: Buffer[] = [];
  for (let o = 8; o < b.length; o += 12 + b.readUInt32BE(o))
    if (b.toString('ascii', o + 4, o + 8) === 'IDAT')
      idat.push(b.subarray(o + 8, o + 8 + b.readUInt32BE(o)));
  return inflateSync(Buffer.concat(idat));
}
const moduleTable = async () =>
  (
    (await import(/* @vite-ignore */ pathToFileURL(OUT_PATH).href)) as {
      default: typeof BARKOD_SHAPE_DATA;
    }
  ).default;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the barcode shapes Worker module', () => {
  it('is what the generator writes from shapes.generated.ts today', async () => {
    expect(readFileSync(OUT_PATH, 'utf8')).toBe(await renderBarcodeShapesModule());
    expect(await moduleTable()).toEqual(BARKOD_SHAPE_DATA);
  });

  it('the ids written in shapes.ts are the outlines, in the same order', () => {
    expect(RECEIPT_BARCODE_SHAPES).toEqual(Object.keys(BARKOD_SHAPE_DATA));
    expect(golden.shapes).toEqual(Object.keys(BARKOD_SHAPE_DATA));
  });

  it('draws every barcode exactly as before, from the module table', async () => {
    registerBarcodeShapes(await moduleTable());
    const svg: Record<string, string> = {};
    const png: Record<string, string> = {};
    for (const shape of ['plain', ...RECEIPT_BARCODE_SHAPES])
      for (const value of VALUES) {
        for (const exact of [false, true])
          svg[[shape, value, exact].join('|')] = hash(
            renderBarcodeSvg({ value, shape, exact, displayPx: 360 }) +
              renderBarcodeSvg({ value, shape, exact, label: false, ink: '#111111', idSuffix: 'x' })
          );
        const r = await renderBarcodePng({ value, shape });
        png[[shape, value].join('|')] = [r.shape, r.width, r.height, hash(pixels(r.png))].join(':');
      }
    expect(svg).toEqual(golden.svg);
    expect(png).toEqual(golden.png);
  });

  it('with the API Worker switch on, a shape throws until the table is registered, never a silent plain', async () => {
    vi.stubGlobal('EBDA_BARCODE_SHAPES_AS_MODULE', true);
    vi.resetModules();
    const s = await import('../../../packages/shared/src/barcode/shapes');
    expect(s.barcodeShapesReady()).toBe(false);
    expect(() => s.barcodeShapeData('cat')).toThrow('not loaded');
    s.registerBarcodeShapes(await moduleTable());
    expect(s.barcodeShapeData('cat')).toEqual(BARKOD_SHAPE_DATA.cat);
  });

  it('wrangler.jsonc turns the switch on', () => {
    const jsonc = readFileSync(join(__dirname, '../../../apps/api/wrangler.jsonc'), 'utf8');
    expect(jsonc).toContain('"define": { "EBDA_BARCODE_SHAPES_AS_MODULE": "true" }');
  });
});
