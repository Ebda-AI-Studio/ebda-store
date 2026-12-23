import { z } from 'zod/v3';
import { BARKOD_SHAPE_DATA } from './shapes.generated';

/**
 * The 24 BARKOD studio shapes Ahmad approved (docs/third-party/barkod-studio.md). Written out here because the ids are
 * needed at start-up and the outlines are not; a test pins this list to shapes.generated.ts, order included.
 */
export const RECEIPT_BARCODE_SHAPES = [
  'palm',
  'horse',
  'paw',
  'burger',
  'cat',
  'ghost',
  'angry-shark',
  'shark',
  'gym-dude',
  'heart',
  'dog',
  'whale',
  'bat',
  'pizza',
  'cloud',
  'spider',
  'big-cake',
  'lemon',
  'ring',
  'diamond',
  'pineapple',
  'french-fries',
  'hot-dog',
  'cookie',
] as const satisfies readonly string[] as readonly [string, ...string[]];
export type BarcodeShapeId = string;

type BarcodeShapeTable = typeof BARKOD_SHAPE_DATA;
// Defined only by apps/api/wrangler.jsonc: the API Worker drops the outlines from its main script (row 3841) and
// registers them from its own module before it draws a shape. Everywhere else they are here from the start.
declare const EBDA_BARCODE_SHAPES_AS_MODULE: boolean | undefined;
let table: BarcodeShapeTable | undefined =
  typeof EBDA_BARCODE_SHAPES_AS_MODULE === 'undefined' ? BARKOD_SHAPE_DATA : undefined;
export const registerBarcodeShapes = (data: BarcodeShapeTable): void => {
  table = data;
};
export const barcodeShapesReady = (): boolean => table !== undefined;

/** `settings.receiptBarcodeShape`: plain bars (default), off, or a shape id. */
export const receiptBarcodeShapeSchema = z.enum(['plain', 'off', ...RECEIPT_BARCODE_SHAPES] as [
  string,
  ...string[],
]);
export type ReceiptBarcodeShape = z.infer<typeof receiptBarcodeShapeSchema>;
export const DEFAULT_RECEIPT_BARCODE_SHAPE = 'plain';

export const BARCODE_SHAPE_CREDIT =
  'Shape drawings by BARKOD studio (barkod.studio), used with permission.';

/** The outline of one shape, or undefined for an unknown id. Throws before the table is registered: never a silent plain. */
export function barcodeShapeData(id: string) {
  if (!table) throw new Error('barcode shape table not loaded');
  return table[id];
}
