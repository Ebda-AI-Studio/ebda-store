// A dependency-free module on purpose: store.service imports it, and many tests mock lib/public-cache wholesale.
/**
 * Cache key of a store's committed public layout response (`public-store-layout.routes.ts`), for EVERY store (DO-CALLS-ALL-1221; it was
 * demo showrooms only). Cleared by `bustStoreCaches` on every writer of what the response reads (layout_settings, template, look, the
 * published page revision): see `tests/unit/layout-cache-writers.test.ts`. v3: every store, not only showrooms (a v2 `layout-demo` entry
 * is simply never read again and expires).
 */
export function layoutCacheKey(storeId: string): string {
  return `public:layout:v3:${storeId}`;
}
