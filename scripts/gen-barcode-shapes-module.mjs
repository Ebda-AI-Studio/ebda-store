#!/usr/bin/env node
/**
 * Builds apps/api/src/cf/modules/barcode-shapes.mjs (row 3841): the BARKOD shape outlines on their own, so the API Worker
 * ships them as a separate ES module loaded on the first shaped barcode, not as part of the main script.
 * Source: packages/shared/src/barcode/shapes.generated.ts. Shape drawings (c) BARKOD studio, used with permission.
 *   node scripts/gen-barcode-shapes-module.mjs     write (the freshness test is tests/unit/ops/barcode-shapes-module.test.ts)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT_PATH = path.join(ROOT, 'apps/api/src/cf/modules/barcode-shapes.mjs');
export const BANNER =
  '/* The BARKOD studio shape outlines (used with permission) as a separate Worker module, built by scripts/gen-barcode-shapes-module.mjs (row 3841). Do not edit. */\n';

export async function renderBarcodeShapesModule() {
  const { build } = await import('esbuild');
  const r = await build({
    stdin: {
      contents:
        "export { BARKOD_SHAPE_DATA as default } from './packages/shared/src/barcode/shapes.generated';",
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    logLevel: 'warning',
  });
  return BANNER + Buffer.from(r.outputFiles[0].contents).toString('utf8');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const next = await renderBarcodeShapesModule();
  writeFileSync(OUT_PATH, next);
  console.log(`wrote ${OUT_PATH} (${next.length} B)`);
}
