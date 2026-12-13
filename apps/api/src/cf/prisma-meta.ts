/**
 * The prisma-lite model metadata (packages/cf-schema/generated/prisma-meta.json) ships as its own Worker module
 * (design note docs/design/api-bundle-prisma-meta-lazy-module.md: apps/api/src/cf/modules/prisma-meta.mjs, built by
 * scripts/build-help-corpus.mjs at build time, git-ignored, never committed; uploaded by the `rules` entry of wrangler.jsonc), so
 * it is not part of worker.js. It is loaded on the first prisma-lite read and cached per isolate. A variable specifier is left
 * alone by the bundler: in the deployed bundle this file lives inside the root-level worker.js, so the module is
 * './cf/modules/...'; unbundled (node, the vitest pools) it is relative to this file. Try both; a missing module fails both
 * and rejects with the first error (the read fails loudly, it never runs against an empty model list).
 */
let metaPromise: Promise<unknown> | undefined;

export function prismaMeta(): Promise<unknown> {
  metaPromise ??= (async () => {
    const specs = ['./cf/modules/prisma-meta.mjs', './modules/prisma-meta.mjs'];
    let first: unknown;
    for (const spec of specs) {
      try {
        return ((await import(/* @vite-ignore */ spec)) as { default: unknown }).default;
      } catch (err) {
        first ??= err;
      }
    }
    throw first;
  })().catch(err => {
    metaPromise = undefined; // a failed load is retried, not cached
    throw err;
  });
  return metaPromise;
}
