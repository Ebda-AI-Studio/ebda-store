/**
 * Products (of the ids asked) that belong to a Shopify import whose prices are not confirmed yet. The store database refuses to
 * make them active (trigger 0012); callers ask FIRST so one held product never aborts a whole selection.
 */
import { storeDb } from './repo-factory';

/**
 * A store still on Postgres has no import tables (they exist only in the store's Durable Object database), so Prisma answers
 * P2021 naming `shopify_import_*`: nothing can be held there. ONLY that answer means "nothing"; any other error (including the
 * Durable Object database failing) is a real failure and is thrown.
 */
export function isMissingImportTable(err: unknown): boolean {
  const e = err as
    | {
        code?: unknown;
        meta?: { modelName?: unknown; driverAdapterError?: { cause?: { table?: unknown } } };
      }
    | null
    | undefined;
  if (e?.code !== 'P2021') return false;
  const table = e.meta?.driverAdapterError?.cause?.table;
  return (
    (typeof e.meta?.modelName === 'string' && e.meta.modelName.startsWith('ShopifyImport')) ||
    (typeof table === 'string' && table.includes('shopify_import_'))
  );
}

export async function heldByImportCurrency(storeId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    return await heldIds(storeId, ids);
  } catch (err) {
    if (isMissingImportTable(err)) return new Set();
    throw err;
  }
}

async function heldIds(storeId: string, ids: string[]): Promise<Set<string>> {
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
