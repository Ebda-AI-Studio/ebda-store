#!/usr/bin/env node
/**
 * Post-`prisma generate` step: rewrite the `inlineSchema` string of every generated client entry with the slimmed
 * schema (scripts/ci/api-bundle-slimming.mjs, Ruling BUNDLE-BUDGET-5), then take the Postgres engine out of the Workers
 * entry, `wasm.js` (design note docs/design/api-bundle-prisma-engine-out.md). Idempotent. Usage:
 *   node scripts/ci/slim-prisma-client.mjs [<generated client dir>]   (default: node_modules/.prisma/client)
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { slimPrismaSchema } from './api-bundle-slimming.mjs';

const INLINE = /("inlineSchema": )("(?:[^"\\]|\\.)*")/;

/** Returns the bytes saved in one generated file (0 when it has no inline schema). */
export function slimGeneratedFile(file) {
  const src = readFileSync(file, 'utf8');
  const m = INLINE.exec(src);
  if (!m) return 0;
  const slim = JSON.stringify(slimPrismaSchema(JSON.parse(m[2])));
  if (slim.length >= m[2].length) return 0;
  writeFileSync(
    file,
    src.replace(INLINE, (_all, key) => key + slim)
  );
  return m[2].length - slim.length;
}

/** First line of the replaced block. Guard: `query_compiler_bg.js` in BANNED_BUNDLE_INPUTS (worker-startup-budget.mjs). */
const ENGINE_OUT = '// ebda: Workers client without a Postgres engine (scripts/ci/slim-prisma-client.mjs)';
const CLIENT_FROM = 'const config = {\n';
const CLIENT_TO = 'const PrismaClient = getPrismaClient(config)\n';

/**
 * `wasm.js` is the entry the `workerd` condition picks, and the API Worker has no Postgres (NEON-ZERO N-17): it never builds a
 * PrismaClient. The block that only feeds one (the inline schema, the runtime data model, the wasm query compiler) is replaced
 * by a class that refuses by name. Everything above it stays as Prisma generated it: the `Prisma` namespace (Decimal, sql,
 * null types, error classes) and every enum, over the same Prisma runtime. Node uses index.js, which is not touched.
 * THROWS when the generated file no longer has the block (a Prisma upgrade): never a silent no-op.
 */
export function dropWorkerEngine(file) {
  const src = readFileSync(file, 'utf8');
  if (src.includes(ENGINE_OUT)) return 0;
  const from = src.indexOf(CLIENT_FROM);
  const to = src.indexOf(CLIENT_TO);
  if (from < 0 || to < from || src.indexOf(CLIENT_FROM, from + 1) >= 0)
    throw new Error(`slim-prisma-client: ${file} has no client block to replace (new Prisma?)`);
  const out =
    src.slice(0, from) +
    `${ENGINE_OUT}
defineDmmfProperty(exports.Prisma, { models: {}, enums: {}, types: {} })
class PrismaClient {
  constructor() {
    throw Object.assign(
      new Error('POSTGRES_REMOVED: the Workers Prisma client has no engine; use the StoreDO / D1'),
      { code: 'POSTGRES_REMOVED' }
    )
  }
}
` +
    src.slice(to + CLIENT_TO.length);
  writeFileSync(file, out);
  return Buffer.byteLength(src) - Buffer.byteLength(out);
}

export function slimGeneratedClient(dir) {
  let saved = 0;
  for (const f of ['wasm.js', 'edge.js', 'index.js']) {
    const p = path.join(dir, f);
    if (existsSync(p)) saved += slimGeneratedFile(p);
  }
  const worker = path.join(dir, 'wasm.js');
  if (existsSync(worker)) saved += dropWorkerEngine(worker);
  return saved;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir =
    process.argv[2] ??
    path.join(
      path.dirname(createRequire(import.meta.url).resolve('@prisma/client/package.json')),
      '../../.prisma/client'
    );
  console.log(`slim-prisma-client: ${dir}: -${slimGeneratedClient(dir)} B`);
}
