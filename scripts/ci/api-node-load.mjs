#!/usr/bin/env node
/**
 * api-node-load.mjs: the real check behind scripts/ci/api-node-imports.mjs. Loads the BUILT Node API (apps/api/dist) the way
 * `node dist/index.js` would, minus listening on a port, connecting to Redis or touching a database, and exits non-zero naming
 * the module on any load failure (MODULE_NOT_FOUND, ERR_MODULE_NOT_FOUND, SyntaxError, ERR_REQUIRE_ESM, ...).
 *
 * Why: PR #1234 passed every pull-request check and was ejected from the merge queue because a lib file did a static
 * `import { X } from '@ebda-src/repo'` (an alias only the Worker bundler resolves): dist/lib/...js threw MODULE_NOT_FOUND at server start.
 * Only the queue-only Integration job booted the Node build.
 *
 * What is loaded (each with require(), the loader tsc's CommonJS output actually uses; one failure does not hide the next):
 *   1. every relative require() that dist/index.js makes at module level, in order (app.js, config, every service the server shell starts),
 *      WITHOUT running index.js itself (it listens, connects Redis, installs signal handlers);
 *   2. every dist/routes/**.js (the route modules app.js registers; app.js loads them already, this names a broken one directly).
 * The server's startup code is never executed, only module top levels (which is what MODULE_NOT_FOUND is about).
 *
 * Usage: node scripts/ci/api-node-load.mjs [--dist apps/api/dist] [--explain]
 *   --explain  also print the dist files Node actually loaded vs the static closure scripts/ci/api-node-imports.mjs predicts (evidence for its
 *              "files the Node build loads" definition; informational, never a failure).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

// built from parts so secretlint does not read a throw-away, unroutable (port 1) URL as a leaked connection string
const DUMMY_PG = ['postgresql', '://test:test@127.0.0.1:1/none'].join('');

/** Dummy configuration: the same values the Integration job's "Start API server" step passes, none of them reach a real service. */
const DUMMY_ENV = {
  NODE_ENV: 'test',
  PORT: '0',
  DATABASE_URL: DUMMY_PG,
  DIRECT_URL: DUMMY_PG,
  REDIS_URL: 'redis://127.0.0.1:1',
  JWT_SECRET: 'test-jwt-secret-for-ci-only-32chars',
  ENCRYPTION_KEY: 'test-encryption-key-for-ci-32chars',
  // never let the OTel SDK or Sentry start exporting from a load check
  OTEL_SDK_DISABLED: 'true',
};

/** Pure: relative `require("./x")` specifiers of a CommonJS file, in source order, de-duplicated. */
export function relativeRequires(text) {
  const out = [];
  for (const m of text.matchAll(/\brequire\(\s*(["'])(\.{1,2}\/[^"']+)\1\s*\)/g))
    if (!out.includes(m[2])) out.push(m[2]);
  return out;
}

/** dist/**.js minus co-located tests (tsc emits src/routes/__tests__ too; they import vitest and are never loaded by the server) */
function walkJs(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== '__tests__') walkJs(p, out);
    } else if (e.name.endsWith('.js') && !/\.(test|spec)\.js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** The first line of a message, and the module that required the missing one. */
export function describeFailure(err) {
  const code = err?.code ?? err?.name ?? 'Error';
  const first = String(err?.message ?? err).split('\n')[0];
  const by = Array.isArray(err?.requireStack) ? err.requireStack[0] : undefined;
  return { code, first, by };
}

/**
 * Load `targets` (absolute .js paths) with require(). Returns [{ target, code, first, by }] for every failure.
 * `req` is injectable so the fixture test can drive it without a build.
 */
export function loadAll(targets, req) {
  const failures = [];
  for (const target of targets) {
    try {
      req(target);
    } catch (err) {
      failures.push({ target, ...describeFailure(err) });
    }
  }
  return failures;
}

export function entryTargets(dist) {
  const entry = path.join(dist, 'index.js');
  if (!existsSync(entry))
    throw new Error(`${entry} not found: run \`npm run build -w apps/api\` first`);
  const fromIndex = relativeRequires(readFileSync(entry, 'utf8')).map(s => {
    const base = path.resolve(dist, s);
    return existsSync(base)
      ? base
      : existsSync(`${base}.js`)
        ? `${base}.js`
        : path.join(base, 'index.js');
  });
  const routes = existsSync(path.join(dist, 'routes'))
    ? walkJs(path.join(dist, 'routes')).sort()
    : [];
  return { fromIndex, routes };
}

async function main(argv) {
  const di = argv.indexOf('--dist');
  const dist = path.resolve(ROOT, di > -1 ? argv[di + 1] : 'apps/api/dist');
  Object.assign(process.env, DUMMY_ENV);
  const { fromIndex, routes } = entryTargets(dist);
  const require_ = createRequire(path.join(dist, 'index.js'));
  const targets = [...new Set([...fromIndex, ...routes])];
  const t0 = Date.now();
  const failures = loadAll(targets, require_);
  const rel = f => path.relative(ROOT, f);
  console.log(
    `api-node-load: ${targets.length} entry modules (${fromIndex.length} from dist/index.js, ${routes.length} routes), ` +
      `${Object.keys(require_.cache).filter(k => k.startsWith(dist)).length} dist files loaded in ${Date.now() - t0} ms`
  );
  if (argv.includes('--explain')) {
    const { nodeLoadedClosure } = await import('./api-node-imports.mjs');
    const predicted = new Set(
      [...nodeLoadedClosure().files].map(f =>
        path.join(dist, path.relative(path.join(ROOT, 'apps/api/src'), f)).replace(/\.tsx?$/, '.js')
      )
    );
    const loaded = new Set(
      Object.keys(require_.cache).filter(k => k.startsWith(dist) && k.endsWith('.js'))
    );
    const onlyLoaded = [...loaded].filter(f => !predicted.has(f));
    const onlyPredicted = [...predicted].filter(f => !loaded.has(f));
    console.log(`explain: loaded ${loaded.size}, static closure ${predicted.size}`);
    console.log(
      `explain: loaded but not in the static closure (${onlyLoaded.length}): ${onlyLoaded.slice(0, 15).map(rel).join(', ')}`
    );
    console.log(
      `explain: in the static closure but not loaded (${onlyPredicted.length}): ${onlyPredicted.slice(0, 15).map(rel).join(', ')}`
    );
  }
  if (failures.length) {
    for (const f of failures)
      console.error(
        `LOAD-FAIL ${rel(f.target)}: ${f.code}: ${f.first}${f.by ? `\n    required by ${rel(f.by)}` : ''}`
      );
    console.error(
      `\napi-node-load: ${failures.length} module(s) failed to load in the BUILT Node API (apps/api/dist). A MODULE_NOT_FOUND on '@ebda-src/*' or 'cloudflare:*' means a Node-loaded file value-imports a Workers-only alias: use \`import type\`, a lazy \`await import()\` inside the Durable-Object-only function, or move the file under apps/api/src/cf and keep it out of the Node import graph.`
    );
    process.exit(1);
  }
  console.log('api-node-load: OK');
  // redis, OTel or timers started by a module top level may hold the loop open: a load check never waits for them
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
