import { storeDirectory } from '@ebda/database';

/**
 * Names for the stores an audit-log page mentions, removed stores included (their history must still be readable).
 * Reads the platform directory only, no store's own data, so there is nothing to skip for a store whose data is gone.
 */
export async function auditStoreNames(ids: ReadonlySet<string>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (ids.size === 0) return names;
  for (const s of await storeDirectory(d => ids.has(d.id), { includeDeleted: true }))
    names.set(s.id, s.name);
  return names;
}
