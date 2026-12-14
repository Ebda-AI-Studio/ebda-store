/** Pure helpers of the platform (super-admin) lists, kept out of the route so they are testable (QA 2026-12-14). */

/** The first `n` ids that are NOT showroom (is_demo) stores, in the order given (the "Recent stores" card; Ruling STOREQA-2). */
export async function firstRealStoreIds(
  ids: string[],
  n: number,
  isDemo: (id: string) => Promise<boolean>
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of ids) {
    if (out.size >= n) break;
    if (!(await isDemo(id))) out.add(id);
  }
  return out;
}

/**
 * The store an audit-log row is about: its `storeId`, else (a platform-level row such as "Changed something in a store (ID: 080fffa8)",
 * which carries no storeId) its `resourceId` when the resource IS a store.
 */
export function auditTargetStoreId(l: {
  storeId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
}): string | null {
  return (
    l.storeId ||
    (l.resourceType === 'store' || l.resourceType === 'store_access' ? l.resourceId : null) ||
    null
  );
}
