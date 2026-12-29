/**
 * The Postgres side of the pre-deletion records archive (Ruling RECORDS-ARCHIVE-1): reads the rows the store deletion is about to
 * destroy, and the merchant's record documents from the store's private folder, for `exportRecordsToArchive`.
 *
 * Everything here is read INSIDE the deletion's own transaction, so the archive holds exactly what that transaction then deletes:
 * a sale that lands after the read is refused by the money gate that runs in the same transaction, before any delete.
 */
import { cfBindings } from '../cf/bindings';
import { StorageService } from '../services/storage.service';
import logger from './logger';
import {
  exportRecordsToArchive,
  isArchivedDocument,
  type R2RecordsBucket,
  type RecordRow,
  type RecordsSource,
} from './records-archive';

/** The slice of a Prisma transaction this needs; typed loosely so the module does not pull the client into workerd. */
interface Tx {
  journalEntry: { findMany(a: unknown): Promise<unknown[]> };
  expense: { findMany(a: unknown): Promise<unknown[]> };
  purchaseOrder: { findMany(a: unknown): Promise<unknown[]> };
  store: { findUnique(a: unknown): Promise<{ name?: string | null } | null> };
}

const iso = (d: unknown): string | null =>
  d instanceof Date ? d.toISOString() : typeof d === 'string' ? d : null;
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** The store's private folder in `ebda-private`: the merchant's own documents (media lives in the other bucket). */
const storeDocumentsPrefix = (storeId: string) => `stores/${storeId}/`;

async function listDocuments(
  r2: R2RecordsBucket | undefined,
  storeId: string
): Promise<Array<{ name: string; bytes: Uint8Array }>> {
  if (!r2) return [];
  const prefix = storeDocumentsPrefix(storeId);
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await r2.list({ prefix, ...(cursor ? { cursor } : {}), limit: 1000 });
    for (const o of page.objects)
      if (isArchivedDocument(o.key.slice(prefix.length))) keys.push(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const out: Array<{ name: string; bytes: Uint8Array }> = [];
  for (const key of keys) {
    const obj = await r2.get(key);
    if (!obj) continue;
    out.push({ name: key.slice(prefix.length), bytes: new Uint8Array(await obj.arrayBuffer()) });
  }
  return out;
}

// pq-allow(unused-export): imported by tests/unit/records-archive.test.ts
export function recordsSourceFromTx(
  tx: Tx,
  storeId: string,
  r2: R2RecordsBucket | undefined
): RecordsSource {
  return {
    async journal(): Promise<RecordRow[]> {
      if (!tx.journalEntry) return [];
      const entries = (await tx.journalEntry.findMany({
        where: { storeId },
        orderBy: { postedAt: 'asc' },
        select: {
          id: true,
          entryNumber: true,
          postedAt: true,
          source: true,
          sourceId: true,
          status: true,
          memo: true,
          memoAr: true,
          lines: {
            orderBy: { id: 'asc' },
            select: {
              accountId: true,
              debit: true,
              credit: true,
              currency: true,
              fxRate: true,
              originalAmount: true,
              lineMemo: true,
              lineMemoAr: true,
              refTable: true,
              refId: true,
            },
          },
        },
      })) as Array<Record<string, unknown>>;
      return entries.map(e => {
        return {
          t: 'journal' as const,
          at: iso(e.postedAt),
          id: e.id,
          entryNumber: e.entryNumber,
          postedAt: iso(e.postedAt),
          source: e.source,
          sourceId: e.sourceId,
          status: e.status,
          memo: e.memo,
          memoAr: e.memoAr,
          // postedBy is an actor id: left out on purpose (no personal fields in the archive)
          lines: (e.lines as Array<Record<string, unknown>>).map(l => ({
            accountId: l.accountId,
            debit: num(l.debit),
            credit: num(l.credit),
            currency: l.currency,
            fxRate: l.fxRate === null || l.fxRate === undefined ? null : String(l.fxRate),
            originalAmount: num(l.originalAmount),
            lineMemo: l.lineMemo,
            lineMemoAr: l.lineMemoAr,
            refTable: l.refTable,
            refId: l.refId,
          })),
        };
      });
    },

    async expenses(): Promise<RecordRow[]> {
      if (!tx.expense) return [];
      const rows = (await tx.expense.findMany({
        where: { storeId },
        orderBy: { expenseDate: 'asc' },
        select: {
          id: true,
          expenseNumber: true,
          supplierId: true,
          expenseAccountId: true,
          paidFromAccountId: true,
          amount: true,
          taxAmount: true,
          total: true,
          currency: true,
          fxRate: true,
          originalAmount: true,
          expenseDate: true,
          status: true,
          receiptImageUrl: true,
        },
      })) as Array<Record<string, unknown>>;
      return rows.map(e => {
        return {
          t: 'expense' as const,
          at: iso(e.expenseDate),
          id: e.id,
          expenseNumber: e.expenseNumber,
          supplierId: e.supplierId,
          expenseAccountId: e.expenseAccountId,
          paidFromAccountId: e.paidFromAccountId,
          amount: num(e.amount),
          taxAmount: num(e.taxAmount),
          total: num(e.total),
          currency: e.currency,
          fxRate: e.fxRate === null || e.fxRate === undefined ? null : String(e.fxRate),
          originalAmount: num(e.originalAmount),
          expenseDate: iso(e.expenseDate),
          status: e.status,
          // the receipt itself is copied as a document; ocrJson is a derived blob and is left out
          receiptImageUrl: e.receiptImageUrl,
        };
      });
    },

    async purchaseOrders(): Promise<RecordRow[]> {
      if (!tx.purchaseOrder) return [];
      const rows = (await tx.purchaseOrder.findMany({
        where: { storeId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          supplierId: true,
          poNumber: true,
          status: true,
          expectedDate: true,
          receivedAt: true,
          subtotal: true,
          taxAmount: true,
          shippingCost: true,
          total: true,
          currency: true,
          notes: true,
          notesAr: true,
          createdAt: true,
          items: {
            orderBy: { id: 'asc' },
            select: {
              productId: true,
              variantId: true,
              qty: true,
              qtyReceived: true,
              unitCost: true,
              total: true,
              notes: true,
            },
          },
        },
      })) as Array<Record<string, unknown>>;
      return rows.map(p => {
        return {
          t: 'purchase_order' as const,
          at: iso(p.createdAt),
          id: p.id,
          supplierId: p.supplierId,
          poNumber: p.poNumber,
          status: p.status,
          expectedDate: iso(p.expectedDate),
          receivedAt: iso(p.receivedAt),
          subtotal: num(p.subtotal),
          taxAmount: num(p.taxAmount),
          shippingCost: num(p.shippingCost),
          total: num(p.total),
          currency: p.currency,
          notes: p.notes,
          notesAr: p.notesAr,
          createdAt: iso(p.createdAt),
          // createdBy / receivedBy are actor ids: left out on purpose
          items: (p.items as Array<Record<string, unknown>>).map(i => ({
            productId: i.productId,
            variantId: i.variantId,
            qty: num(i.qty),
            qtyReceived: num(i.qtyReceived),
            unitCost: num(i.unitCost),
            total: num(i.total),
            notes: i.notes,
          })),
        };
      });
    },

    documents: () => listDocuments(r2, storeId),

    async storeName() {
      if (!tx.store) return null;
      const s = await tx.store.findUnique({ where: { id: storeId }, select: { name: true } });
      return s?.name ?? null;
    },
  };
}

/**
 * The private bucket: `STORE_BACKUPS` on a Worker (the fiscal archive lives there too). The Node API has no binding, and there the
 * same bucket is reached through S3 - the archive must work wherever the store's own documents do, or a deletion could never run
 * outside Cloudflare.
 */
const s3RecordsBucket = (): R2RecordsBucket => ({
  put: (key, value) =>
    StorageService.putPrivateObject(
      key,
      Buffer.from(
        typeof value === 'string'
          ? Buffer.from(value, 'utf8')
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value)
      ),
      'application/octet-stream'
    ),
  get: async key => {
    try {
      const o = await StorageService.getPrivate(key);
      return {
        text: async () => o.body.toString('utf8'),
        arrayBuffer: async () =>
          o.body.buffer.slice(
            o.body.byteOffset,
            o.body.byteOffset + o.body.byteLength
          ) as ArrayBuffer,
      };
    } catch (err) {
      if ((err as { code?: unknown }).code === 'NOT_FOUND') return null;
      throw err;
    }
  },
  list: async opts => {
    const all = await StorageService.listPrivate(opts?.prefix ?? '');
    return { objects: all, truncated: false };
  },
});

const recordsBucket = (): R2RecordsBucket | undefined =>
  (cfBindings()?.STORE_BACKUPS as R2RecordsBucket | undefined) ??
  (!cfBindings() && StorageService.privateConfigured() ? s3RecordsBucket() : undefined);

/**
 * The one step the store deletion calls BEFORE anything is destroyed (Ruling RECORDS-ARCHIVE-1). It throws on any failure, so the
 * deletion stops with nothing deleted and can be retried.
 *
 * `tx` is the deletion's own transaction when the store's rows live in Postgres. A store on its Durable Object keeps its rows
 * (its erasure anonymises, it never wipes), so only its documents are copied there.
 */
export async function archiveStoreRecords(
  storeId: string,
  tx?: Tx,
  opts: { copyDocuments?: boolean } = {}
): Promise<{ rows: number; files: number; written: boolean }> {
  const r2 = recordsBucket();
  const source = tx
    ? recordsSourceFromTx(tx, storeId, r2)
    : {
        journal: async () => [] as RecordRow[],
        expenses: async () => [] as RecordRow[],
        purchaseOrders: async () => [] as RecordRow[],
        documents: () => listDocuments(r2, storeId),
        storeName: async () => null,
      };
  // No bucket and nothing to keep (a store that never sold, with no document): there is nothing to write, and a store deletion in
  // an environment with no archive bucket (a dev or test API) must still run. Any record at all and the missing bucket throws.
  if (!r2) {
    // A read that fails counts as "there is something to keep", so the missing bucket still throws below.
    const nothing = await Promise.all([
      source.journal(),
      source.expenses(),
      source.purchaseOrders(),
      source.documents(),
    ]).then(
      rows => rows.every(r => r.length === 0),
      () => false
    );
    if (nothing) {
      logger.info({ storeId }, 'records-archive: nothing to keep');
      return { rows: 0, files: 0, written: false };
    }
  }
  const { manifest, written } = await exportRecordsToArchive(
    storeId,
    source,
    r2,
    () => new Date(),
    opts
  );
  const rows = manifest.counts.journal + manifest.counts.expenses + manifest.counts.purchaseOrders;
  logger.info(
    { storeId, rows, files: manifest.counts.files, written },
    '[RECORDS_ARCHIVE] store records archived before deletion'
  );
  return { rows, files: manifest.counts.files, written };
}
