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
 * Semantics: only an unset `charset` is defaulted; a caller that sets one keeps it. The JS meaning is identical (esbuild escapes
 * U+2028/2029 and lone surrogates itself); Workers read module source as UTF-8. Without the preload the build is unchanged
 * (bigger, still correct), so forgetting it is never a correctness problem.
 */
const Module = require('node:module');

const FNS = new Set(['build', 'buildSync', 'context', 'transform', 'transformSync']);
const cache = new WeakMap();

function patch(esbuild) {
  if (!esbuild || typeof esbuild.build !== 'function') return esbuild;
  if (cache.has(esbuild)) return cache.get(esbuild);
  // A Proxy, not an assignment: esbuild's exports are getter-only.
  const wrapped = new Proxy(esbuild, {
    get(target, key) {
      const value = target[key];
      if (!FNS.has(key) || typeof value !== 'function') return value;
      return function (options, ...rest) {
        const next =
          options && typeof options === 'object' && options.charset === undefined
            ? { ...options, charset: 'utf8' }
            : options;
        return value.call(this, next, ...rest);
      };
    },
  });
  cache.set(esbuild, wrapped);
  return wrapped;
}

const load = Module._load;
Module._load = function (request) {
  const loaded = load.apply(this, arguments);
  return /(^|[\\/])esbuild([\\/]|$)/.test(request) ? patch(loaded) : loaded;
};
