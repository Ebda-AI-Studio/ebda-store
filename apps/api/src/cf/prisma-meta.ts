/**
 * The prisma-lite model metadata (packages/cf-schema/generated/prisma-meta.json) ships as its own Worker module
 * (design note docs/design/api-bundle-prisma-meta-lazy-module.md: apps/api/src/cf/modules/prisma-meta.mjs, built by
 * scripts/build-help-corpus.mjs at build time, git-ignored, never committed; uploaded by the `rules` entry of wrangler.jsonc), so
 * it is not part of worker.js. It is loaded on the first prisma-lite read; the resolved object is kept per isolate. A variable specifier is left
 * alone by the bundler: in the deployed bundle this file lives inside the root-level worker.js, so the module is
 * './cf/modules/...'; unbundled (node, the vitest pools) it is relative to this file. Try both; a missing module fails both
 * and rejects (the read fails loudly, it never runs against an empty model list).
 */
let meta: unknown; // only the RESOLVED value is kept: a pending promise from one request is never awaited by another (workerd)

const MISSING =
  /ERR_MODULE_NOT_FOUND|Cannot find module|No such module|Failed to load url|Failed to resolve import/i;
const isMissing = (err: unknown) =>
  MISSING.test(
    `${(err as { code?: unknown })?.code ?? ''} ${err instanceof Error ? err.message : String(err)}`
  );

/**
 * Loads the first specifier that resolves. When all fail, the error to report is one that is NOT "module not found" if there is one: only one
 * of the two paths exists in each runtime, so the other always fails with not-found and must not hide a real load or evaluation error.
 */
// pq-allow(unused-export): test seam, imported by tests/unit/prisma-meta-module.test.ts
export async function loadFirst(
  specs: readonly string[],
  load: (spec: string) => Promise<unknown>
): Promise<unknown> {
  let error: unknown;
  for (const spec of specs) {
    try {
      return await load(spec);
    } catch (err) {
      if (error === undefined || (isMissing(error) && !isMissing(err))) error = err;
    }
  }
  throw error;
}

export async function prismaMeta(): Promise<unknown> {
  if (meta !== undefined) return meta;
  meta = await loadFirst(
    ['./cf/modules/prisma-meta.mjs', './modules/prisma-meta.mjs'],
    async spec => ((await import(/* @vite-ignore */ spec)) as { default: unknown }).default
  ); // a failed load throws before this assignment: nothing is kept, the next read tries again
  return meta;
}
