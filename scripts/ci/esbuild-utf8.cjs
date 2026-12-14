'use strict';
/**
 * Node preload (`node --require scripts/ci/esbuild-utf8.cjs`, or NODE_OPTIONS) that makes every esbuild build / transform in
 * the process default to `charset: 'utf8'`.
 *
 * WHY (Ruling WEB-BUDGET-RAISE-1 follow-up). esbuild's default charset is ASCII, so every Arabic string literal in the storefront
 * Worker is printed as `سنة` (6 bytes for a 2-byte letter). The Worker bundle is built in TWO esbuild passes that
 * both default to ASCII and neither exposes the option: OpenNext's `bundle-server` (handler.mjs) and wrangler's own bundler
 * (cache-worker-entry.js). Measured on main: ~138,000 escapes, ~550 KB of the raw bundle. Both passes load esbuild through
 * Node's CJS loader (the OpenNext one via ESM `import`, which goes through Module._load too), so one hook covers both.
 *
 * The API Worker uses it too (wrangler's bundler only): worker.js held ~68,600 escapes, ~273 KB. CI dry-run + budget, the workerd boot smoke
 * and the deploy all set it (tests/unit/esbuild-utf8-preload.test.ts pins that); the bundle re-printed with ascii escapes is identical.
 *
 * Semantics: only an unset `charset` is defaulted; a caller that sets one keeps it. The JS meaning is identical (esbuild escapes
 * U+2028/2029 and lone surrogates itself); Workers read module source as UTF-8. Without the preload the build is unchanged
 * (bigger, still correct), so forgetting it is never a correctness problem.
 */
const Module = require('node:module');

const FNS = ['build', 'buildSync', 'context', 'transform', 'transformSync'];
const FN_SET = new Set(FNS);
// esbuild minors this was verified against (the versions in package-lock.json: 0.25.x OpenNext/aws, 0.28.x root + wrangler).
// tests/unit/esbuild-utf8-preload.test.ts fails when the lockfile moves outside this set. A new minor must be re-checked, not assumed.
const SUPPORTED = /^0\.(25|27|28)\./;
const cache = new WeakMap();

function fail(why) {
  // FAIL CLOSED: a build that silently ships ASCII escapes would bring ~550 KB back. Never a no-op.
  throw new Error(
    `esbuild-utf8 preload: ${why} - refusing to continue (scripts/ci/esbuild-utf8.cjs)`
  );
}

function withUtf8(fn) {
  return function (options, ...rest) {
    const next =
      options && typeof options === 'object' && options.charset === undefined
        ? { ...options, charset: 'utf8' }
        : options;
    return fn.call(this, next, ...rest);
  };
}

function wrapObject(esbuild) {
  const out = {};
  for (const key of Object.keys(esbuild)) {
    if (key === 'default') continue;
    const value = esbuild[key];
    out[key] = FN_SET.has(key) && typeof value === 'function' ? withUtf8(value) : value;
  }
  // `default` (when an interop layer added one) is esbuild again: wrap it the same way, so `esbuild.default.build` is covered too.
  if (esbuild.default && typeof esbuild.default === 'object')
    out.default = esbuild.default === esbuild ? out : wrapObject(esbuild.default);
  else if ('default' in esbuild) out.default = esbuild.default;
  return out;
}

function patch(esbuild, request) {
  if (cache.has(esbuild)) return cache.get(esbuild);
  for (const k of FNS)
    if (typeof esbuild?.[k] !== 'function')
      fail(`esbuild (${request}) has no ${k}() - its API changed`);
  if (typeof esbuild.version !== 'string' || !SUPPORTED.test(esbuild.version))
    fail(`esbuild ${esbuild.version} (${request}) is not a version this was verified against`);
  // Behaviour probe: the option must still do what we rely on (cheap, once per esbuild copy).
  const probe = esbuild.transformSync('x="\u0633"', { charset: 'utf8' }).code;
  if (!probe.includes('\u0633')) fail(`esbuild ${esbuild.version} ignored charset: 'utf8'`);
  // A plain object that forwards every export, not a Proxy: wrangler 4.17x bundles esbuild behind `__toESM(esbuild)`, which reads
  // the property descriptors of what it is given and copies esbuild's own getters, so a Proxy's `get` trap is never consulted
  // (measured: ~55,000 escapes came back). A plain object's descriptors ARE the wrapped functions, so any copy keeps them.
  const wrapped = wrapObject(esbuild);
  cache.set(esbuild, wrapped);
  return wrapped;
}

if (typeof Module._load !== 'function')
  fail('Module._load is not a function - Node internals changed');
const load = Module._load;
// The esbuild entry module only: `esbuild`, or a path ending in esbuild/lib/main.js (not @esbuild/<platform> binaries, not esbuild-wasm).
const ENTRY = /(^esbuild$)|([\\/]node_modules[\\/]esbuild[\\/](lib[\\/]main(\.js)?)?$)/;
let patched = 0;
Module._load = function (request) {
  const loaded = load.apply(this, arguments);
  if (!ENTRY.test(request)) return loaded;
  patched++;
  return patch(loaded, request);
};
// Node 22 loads an ESM `import ... from 'esbuild'` without Module._load: redirect those imports through the CJS hook above.
if (typeof Module.register !== 'function')
  fail('module.register is not available - Node is too old for the ESM hook');
Module.register('./esbuild-utf8-hooks.mjs', require('node:url').pathToFileURL(__filename));
module.exports = { patchedCount: () => patched };
