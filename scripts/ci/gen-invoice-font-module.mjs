#!/usr/bin/env node
/**
 * Builds apps/api/src/cf/modules/invoice-font.mjs: Noto Sans Arabic for the Arabic invoice, from the files the storefront
 * already serves itself (apps/web/public/fonts/look). The invoice is shown as srcDoc and as a blob: page, so the font travels
 * inside the document; nothing is fetched from Google. One variable file per subset, weights 100-900.
 * Hex, not base64: random base64 spells words that the source scans refuse; gzip brings hex back to the size of the bytes.
 *   node scripts/ci/gen-invoice-font-module.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT_PATH = path.join(ROOT, 'apps/api/src/cf/modules/invoice-font.mjs');

export function renderInvoiceFontModule() {
  const faces = readFileSync(
    path.join(ROOT, 'apps/web/src/lib/look-font-faces.generated.ts'),
    'utf8'
  );
  const re =
    /font-family: 'Noto Sans Arabic'; font-style: normal; font-weight: 400;.*?url\(\/fonts\/look\/([\w-]+\.woff2)\).*?unicode-range: ([^;]+);/g;
  const subsets = [...faces.matchAll(re)].map(([, file, range]) => ({ file, range }));
  if (subsets.length !== 3) throw new Error(`expected 3 subsets, found ${subsets.length}`);
  const rows = subsets.map(({ file, range }) => {
    const hex = readFileSync(path.join(ROOT, 'apps/web/public/fonts/look', file)).toString('hex');
    // Short lines: one line of 330,000 characters made the source scans run for minutes.
    const lines = hex.match(/.{1,90}/g).map(l => `      '${l}',\n`);
    return `  {\n    range:\n      '${range}',\n    hex: [\n${lines.join('')}    ].join(''),\n  },\n`;
  });
  return `/* Built by scripts/ci/gen-invoice-font-module.mjs. Do not edit. */\nexport default [\n${rows.join('')}];\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(OUT_PATH, renderInvoiceFontModule());
}
