/**
 * NEON-ZERO (Ruling NZ-C-4): the super-admin fiscal archive without Postgres. A store's fiscal documents are rows of that
 * store (its DO, or Postgres for a store not yet moved), so the archive view reads them through `storeDb`; the store list is D1.
 * A DELETED DO store has no D1 directory row nor reachable DO any more, so this view lists live stores only; the routes add
 * deleted DO stores from the platform archive (lib/fiscal-archive-store.ts, Ruling FISCAL-ARCHIVE-1).
 *
 * These are tax records: nothing here may leave one out silently, so lists are read in pages to the end, never "the newest N".
 */
import logger from './logger';
import { storeDb } from './repo-factory';
import { hubFanout, hubStoreIdsAfter, hubStoresById } from './platform-hub';
import type { FiscalArchiveRow, FiscalArchiveStoreRow } from './definer';
import { ALL_STORES } from './store-owner';

const DOC_PAGE = 500;

/**
 * One page of live stores that have documents; ask again with `nextCursor` until it is null. `unreadable` counts the stores of
 * this page that did not answer, so the screen can say that the list is not complete; `empty` names those without a document.
 */
export async function fiscalArchiveStoresHub(cursor?: string): Promise<{
  stores: FiscalArchiveStoreRow[];
  nextCursor: string | null;
  unreadable: number;
  empty: string[];
}> {
  const { ids, nextCursor } = await hubStoreIdsAfter(ALL_STORES, cursor);
  let unreadable = 0;
  const names = new Map((await hubStoresById(ids)).map(s => [s.id, s.name]));
  const parts = await hubFanout(
    ids,
    async storeId => {
      const db = await storeDb(storeId);
      const [documentCount, last] = await Promise.all([
        db.fiscalDocument.count({ where: { storeId } }),
        db.fiscalDocument.findFirst({
          where: { storeId },
          orderBy: { issuedAt: 'desc' },
          select: { issuedAt: true },
        }),
      ]);
      return { documentCount, lastIssuedAt: last?.issuedAt ?? null };
    },
    (storeId, err) => {
      unreadable++;
      logger.warn({ err, storeId }, '[FISCAL] archive list: a store could not be read');
    }
  );
  return {
    stores: parts
      .filter(p => p.value.documentCount > 0)
      .map(p => ({
        storeId: p.storeId,
        storeName: names.get(p.storeId) ?? null,
        documentCount: p.value.documentCount,
        lastIssuedAt: p.value.lastIssuedAt,
        storeExists: true,
      })),
    nextCursor,
    unreadable,
    empty: parts.filter(p => p.value.documentCount === 0).map(p => p.storeId),
  };
}

const archiveRow = (r: FiscalArchiveRow): FiscalArchiveRow => ({
  id: r.id,
  storeId: r.storeId,
  orderId: r.orderId,
  docType: r.docType,
  number: r.number,
  status: r.status,
  issuedAt: r.issuedAt,
  cancelledAt: r.cancelledAt,
  originalNumber: r.originalNumber,
  currency: r.currency,
  netAmount: r.netAmount,
  vatAmount: r.vatAmount,
  totalAmount: r.totalAmount,
  vatRateBps: r.vatRateBps,
  sellerTrn: r.sellerTrn,
  payload: r.payload,
  retainUntil: r.retainUntil,
  refundRef: r.refundRef,
});

/** Every document of the store, in no promised order (the caller sorts). */
export async function fiscalArchiveHub(storeId: string): Promise<FiscalArchiveRow[]> {
  const db = await storeDb(storeId);
  const out: FiscalArchiveRow[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await db.fiscalDocument.findMany({
      where: { storeId, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' },
      take: DOC_PAGE,
    });
    out.push(...rows.map(archiveRow));
    if (rows.length < DOC_PAGE) return out;
    after = rows[rows.length - 1]!.id;
  }
}

/** One document by its id. */
export async function fiscalArchiveDocHub(
  storeId: string,
  id: string
): Promise<FiscalArchiveRow | null> {
  const row = await (await storeDb(storeId)).fiscalDocument.findFirst({ where: { storeId, id } });
  return row ? archiveRow(row) : null;
}
