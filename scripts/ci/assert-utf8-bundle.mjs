#!/usr/bin/env node
/**
 * Post-build guard for scripts/ci/esbuild-utf8.cjs: the web and admin Worker bundles must carry Arabic as UTF-8, not as
 * `\u06xx` escapes. Without the preload the web bundle holds ~110,000 of them (~550 KB); with it ~150 remain (regexes and
 * the like). Above `MAX_ARABIC_ESCAPES` the preload was not applied (or silently stopped working): FAIL, never fall back.
 *
 *   node scripts/ci/assert-utf8-bundle.mjs <file>...            (cf-build.sh: the OpenNext handler.mjs files)
 *   import { utf8EscapeProblems } from './assert-utf8-bundle.mjs'  (worker-startup-budget.mjs: wrangler's output bundle)
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_ARABIC_ESCAPES = 2000;
const ARABIC_ESCAPE = /\\u06[0-9A-Fa-f]{2}/g;

/** [] when `text` is clean, else one problem line. */
export function utf8EscapeProblems(text, name, max = MAX_ARABIC_ESCAPES) {
  const n = (text.match(ARABIC_ESCAPE) ?? []).length;
  return n > max
    ? [
        `${name}: ${n} \\u06xx Arabic escapes (limit ${max}): esbuild-utf8 preload not applied (scripts/ci/esbuild-utf8.cjs)`,
      ]
    : [];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('assert-utf8-bundle: no files given');
    process.exit(2);
  }
  const problems = files.flatMap(f => utf8EscapeProblems(readFileSync(f, 'utf8'), f));
  if (problems.length > 0) {
    for (const p of problems) console.error(`::error::${p}`);
    process.exit(1);
  }
  console.log(`assert-utf8-bundle: ${files.length} bundle(s) emit UTF-8`);
}
