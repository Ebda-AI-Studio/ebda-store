/**
 * The barcode shape outlines ship as their own Worker module (row 3841: apps/api/src/cf/modules/barcode-shapes.mjs, built by
 * scripts/gen-barcode-shapes-module.mjs), about 30 KB gzip that is not part of worker.js. Call `ensureBarcodeShapes` before
 * drawing a shape. In Node the outlines are already there and nothing is loaded. A load that fails is retried next time.
 */
import { barcodeShapesReady, registerBarcodeShapes } from '@ebda/shared';
import logger from './logger';

let pending: Promise<void> | undefined;

export function ensureBarcodeShapes(shape: unknown): Promise<void> {
  if (typeof shape !== 'string' || shape === 'plain' || shape === 'off' || barcodeShapesReady())
    return Promise.resolve();
  pending ??= (async () => {
    // Bundled, the uploaded module is named relative to src/; unbundled (the vitest workers pools) it is relative to this file.
    let failure: unknown;
    for (const spec of ['./cf/modules/barcode-shapes.mjs', '../cf/modules/barcode-shapes.mjs']) {
      try {
        const mod = (await import(/* @vite-ignore */ spec)) as {
          default: Parameters<typeof registerBarcodeShapes>[0];
        };
        registerBarcodeShapes(mod.default);
        return;
      } catch (err) {
        failure ??= err;
      }
    }
    throw failure;
  })().catch(err => {
    pending = undefined;
    throw err;
  });
  return pending;
}

/** For an HTML document: a table that will not load costs the barcode (the caller omits it), never the whole document. */
export function ensureBarcodeShapesForHtml(shape: unknown): Promise<void> {
  return ensureBarcodeShapes(shape).catch(err => {
    logger.error({ err }, '[barcode] shape table did not load; the barcode is left off');
  });
}
