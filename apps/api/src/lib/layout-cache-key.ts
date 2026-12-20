// A dependency-free module on purpose: store.service imports it, and many tests mock lib/public-cache wholesale.
/**
 * Cache key of a store's committed public layout response (`public-store-layout.routes.ts`), for EVERY store (it used to
 * be the demo showroom only, Ruling DEMO-LAYOUT-PURGE-1). Cleared by `bustStoreCaches`, which every writer of a layout input
 * ends in (tests/unit/layout-cache-writers-purge.test.ts). v3: the value is the bare response body (a v2 entry held
 * `{ isDemo, body }`), so the bump makes an old entry a clean miss.
 */
export function layoutCacheKey(storeId: string): string {
  return `public:layout:v3:${storeId}`;
}
