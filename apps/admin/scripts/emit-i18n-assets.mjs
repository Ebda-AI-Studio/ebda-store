// Copies the two admin text catalogues, byte for byte, to public/i18n/<locale>.json so the Worker serves them as static assets.
//
// WHY: GET /api/i18n used to import ar.json and en.json, and the build then carried a second copy of both (the route handlers
// and the page tree are separate bundles): about 1.34 MB raw, roughly 250 KB gzip, against a 3.9 MB gzip Worker budget. The route
// now reads them from the asset layer instead (src/app/api/i18n/route.ts). The copies are GENERATED, never edited, and git-ignored.
// Run by `prebuild` / `predev` in apps/admin/package.json.
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCALES = ['ar', 'en'];

/** Copy src/i18n/messages/<locale>.json to <outDir>/<locale>.json for every locale. */
export function emitI18nAssets(srcDir, outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const l of LOCALES)
    copyFileSync(path.join(srcDir, `${l}.json`), path.join(outDir, `${l}.json`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  emitI18nAssets(path.join(root, 'src/i18n/messages'), path.join(root, 'public/i18n'));
}
