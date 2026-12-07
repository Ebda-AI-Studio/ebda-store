/**
 * Products (of the ids asked) that belong to a Shopify import whose prices are not confirmed yet. The store database refuses to
 * make them active (trigger 0012); callers ask FIRST so one held product never aborts a whole selection.
 */
import { storeDb } from './repo-factory';

export async function heldByImportCurrency(storeId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const db = await storeDb(storeId);
  const jobs = await db.shopifyImportJob.findMany({
    where: {
      storeId,
      currencyAcknowledged: false,
      OR: [{ sourceCurrency: null }, { sourceCurrency: { not: 'EGP' } }],
    },
    select: { id: true },
  });
  if (jobs.length === 0) return new Set();
  const held = new Set<string>();
  for (let i = 0; i < ids.length; i += 80) {
    const items = await db.shopifyImportItem.findMany({
      where: {
        storeId,
        kind: 'product',
        jobId: { in: jobs.map(j => j.id) },
        entityId: { in: ids.slice(i, i + 80) },
      },
      select: { entityId: true },
    });
    for (const it of items) if (it.entityId) held.add(it.entityId);
  }
  return held;
}
