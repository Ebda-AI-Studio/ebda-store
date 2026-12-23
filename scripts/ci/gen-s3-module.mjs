#!/usr/bin/env node
/**
 * Builds apps/api/src/cf/modules/aws-s3.mjs (row 3841): the S3 client and presigner (apps/api/src/lib/s3-bundle.ts) bundled on
 * their own, so the API Worker ships them as a separate ES module loaded on the first upload, signed link or bucket sweep, not
 * as part of the main script. Resolved as wrangler resolves the main script (browser platform, workerd conditions) with the same
 * DOM-free XML parser alias (wrangler.jsonc, "@aws-sdk/xml-builder").
 *   node scripts/ci/gen-s3-module.mjs          write
 *   node scripts/ci/gen-s3-module.mjs --check  exit 1 when the committed file was built from other SDK versions
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT_PATH = path.join(ROOT, 'apps/api/src/cf/modules/aws-s3.mjs');
const version = name =>
  JSON.parse(readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
export const banner = () =>
  `/* @aws-sdk/client-s3@${version('@aws-sdk/client-s3')} @aws-sdk/s3-request-presigner@${version('@aws-sdk/s3-request-presigner')} built as a separate Worker module by scripts/ci/gen-s3-module.mjs (row 3841). Do not edit. */\n`;

export async function renderS3Module() {
  const { build } = await import('esbuild');
  const r = await build({
    entryPoints: [path.join(ROOT, 'apps/api/src/lib/s3-bundle.ts')],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
    write: false,
    metafile: true,
    logLevel: 'warning',
    external: [...builtinModules, 'node:*'],
    plugins: [
      {
        // the exact specifier only, as wrangler's alias: esbuild's `alias` also rewrites the stand-in's own dist-es subpaths
        name: 'dom-free-xml',
        setup(b) {
          b.onResolve({ filter: /^@aws-sdk\/xml-builder$/ }, () => ({
            path: path.join(ROOT, 'apps/api/src/cf/stubs/aws-xml-builder.ts'),
          }));
        },
      },
    ],
  });
  // an ES module has no `require`: a dependency that asks for a built-in would fail at run time
  const required = Object.values(r.metafile.inputs)
    .flatMap(input => input.imports)
    .filter(i => i.external && i.kind === 'require-call')
    .map(i => i.path);
  if (required.length > 0) throw new Error(`require() of ${[...new Set(required)].join(', ')}`);
  return banner() + Buffer.from(r.outputFiles[0].contents).toString('utf8');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--check')) {
    if (!readFileSync(OUT_PATH, 'utf8').startsWith(banner())) {
      console.error(`${OUT_PATH} is out of date: run node scripts/ci/gen-s3-module.mjs`);
      process.exit(1);
    }
  } else {
    const next = await renderS3Module();
    writeFileSync(OUT_PATH, next);
    console.log(`wrote ${OUT_PATH} (${next.length} B)`);
  }
}
