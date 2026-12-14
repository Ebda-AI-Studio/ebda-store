/**
 * The capability registry as the engine reads it. It ships as its own Worker module (apps/api/src/cf/modules/assistant-registry.mjs, a git-ignored BUILD OUTPUT of
 * `apps/api/scripts/build-help-corpus.mjs` through the engine's own `toRegistryView`, generated before every build, deploy, test and typecheck: docs/plans/2026-11-24-help-corpus-build-time.md;
 * `npm run gen:assistant-assets` writes it by hand), so its 97 KB is not part of worker.js (design note docs/design/api-bundle-registry-lazy-module.md).
 * `loadStoreRegistry()` loads it on first use and caches it per isolate; a variable specifier is left alone by the bundler: on the Worker it resolves to the uploaded module (named
 * relative to src/), in Node to the file next to the sources. A module that fails to load or is empty rejects with a clear error: it is never an empty tool list.
 */
import type { RegistryCap, RegistryView } from '@ebda/shared/smart-layer';

type StoredCap = Omit<RegistryCap, 'uiLabels'>;

function viewOf(stored: readonly StoredCap[]): RegistryView {
  // The engine's `toRegistryView` accepts the titles as the only UI labels; the same rule is applied here to the stored (label-free) form.
  const caps: RegistryCap[] = stored.map(c => ({
    ...c,
    uiLabels: { ar: [c.title.ar], en: [c.title.en] },
  }));
  const byId = new Map(caps.map(c => [c.id, c]));
  const byPath = new Map<string, RegistryCap>();
  for (const c of caps) for (const p of c.appPaths) if (!byPath.has(p)) byPath.set(p, c);
  return { caps: byId, byAppPath: p => byPath.get(p) };
}

let cached: RegistryView | undefined;

type Importer = (spec: string) => Promise<unknown>;
const nativeImport: Importer = spec => import(/* @vite-ignore */ spec);

/** Reads the module through `importer` and checks it: a failed import or an empty/malformed list is an Error with the specifier, never an empty registry. */
// pq-allow(unused-export): imported by tests/unit/assistant-registry-load.test.ts (failed-load cases)
export async function readRegistryModule(
  spec: string,
  importer: Importer = nativeImport
): Promise<RegistryView> {
  let stored: unknown;
  try {
    stored = ((await importer(spec)) as { default: unknown }).default;
  } catch (err) {
    throw new Error(
      `assistant registry module failed to load (${spec}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!Array.isArray(stored) || stored.length === 0)
    throw new Error(`assistant registry module is empty or malformed (${spec})`);
  return viewOf(stored as StoredCap[]);
}

// pq-allow(unused-export): `importer` is the test seam (tests/unit/assistant-registry-load.test.ts); production passes none
export async function loadStoreRegistry(importer: Importer = nativeImport): Promise<RegistryView> {
  if (cached) return cached;
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  const spec =
    nav?.userAgent === 'Cloudflare-Workers'
      ? './cf/modules/assistant-registry.mjs'
      : '../cf/modules/assistant-registry.mjs';
  // Only the RESOLVED view is cached, never the promise: on Workers a promise belongs to the request that made it, so another
  // request awaiting it could hang if that one is cancelled (the runtime loads the module once anyway). Two parallel first loads
  // may both build the view; a failed load leaves nothing behind, so the next call tries again (the pattern of help-index.ts).
  cached = await readRegistryModule(spec, importer);
  return cached;
}

/** Sync read for the adapter: the route awaits `loadStoreRegistry()` first. Throws (never returns an empty registry) when it has not been loaded. */
export const storeRegistry = (): RegistryView => {
  if (!cached)
    throw new Error(
      'assistant registry not loaded: await loadStoreRegistry() before storeAdapter()'
    );
  return cached;
};
