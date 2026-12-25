/**
 * PRE-DELETION RECORDS ARCHIVE (Ruling RECORDS-ARCHIVE-1).
 *
 * A store deletion destroys the books, the expenses and the purchase orders in its own transaction (store.service.ts). Those are
 * accounting records the law keeps, so they are copied out FIRST, into the same private bucket as the fiscal archive, and only then
 * may anything be deleted. The fiscal archive (Ruling FISCAL-ARCHIVE-1, MONEYB-4) already keeps the issued documents, the archived
 * orders and Ebda's VAT rows; this keeps what that archive never held.
 *
 * Layout (the prefix is NOT under `stores/<id>/`, `exports/` or `store-do-backups/`, so no store purge, PDPL export sweep or backup
 * rotation touches it; `exports/` is the only prefix with an expiry lifecycle rule):
 *   records-archive/v1/data/<storeId>.ndjson.gz        one JSON object per line, `t` = journal | expense | purchase_order
 *   records-archive/v1/files/<storeId>/<object name>   the merchant's own record documents, byte for byte
 *   records-archive/v1/manifests/<storeId>.json        written LAST: its presence means the data object is complete + checksummed
 *
 * NO PERSONAL FIELDS: the rows carry amounts, dates, references, statuses and lines. Actor ids (who posted, who created or received)
 * and the OCR blob of a receipt are left out on purpose; buyer and shopper data was never in these tables.
 * A transfer receipt is NOT copied: it is the one document class that can carry the payer's name, account and mobile, and a picture
 * cannot be stripped of them. `EXCLUDED_DOCUMENT_FOLDERS` is where that is decided, and the ruling says why.
 *
 * Write-once: an archive is written only when its checksum differs from the manifest already there, and a run that would leave FEWER
 * rows than the manifest records is refused, so a short retry can never replace a longer record. Idempotent: a retry re-reads and
 * writes nothing when nothing changed.
 */
import { createHash } from 'node:crypto';

// pq-allow(unused-export): asserted outside every purge prefix by tests/unit/records-archive.test.ts
export const RECORDS_ARCHIVE_PREFIX = 'records-archive/v1/';
// pq-allow(unused-export): imported by tests/unit/records-archive.test.ts
export const recordsDataKey = (storeId: string) =>
  `${RECORDS_ARCHIVE_PREFIX}data/${storeId}.ndjson.gz`;
// pq-allow(unused-export): imported by tests/unit/records-archive.test.ts
export const recordsManifestKey = (storeId: string) =>
  `${RECORDS_ARCHIVE_PREFIX}manifests/${storeId}.json`;
const recordsFileKey = (storeId: string, name: string) =>
  `${RECORDS_ARCHIVE_PREFIX}files/${storeId}/${name}`;

/** Mirrors apps/api/src/config/retention.ts (kept literal so this module loads on workerd without the config chain). */
const ARCHIVE_RETENTION_YEARS = 7;
/**
 * The merchant's own RECORD documents, by the folder they are stored in under `stores/<storeId>/` (the private bucket).
 * `tax-documents/` = tax papers, `receipts/` = expense receipts, `catalogimport-` = the files of an import job.
 */
const RECORD_DOCUMENT_FOLDERS = ['tax-documents/', 'receipts/'] as const;
const RECORD_DOCUMENT_PREFIXES = ['catalogimport-'] as const;
/**
 * NOT copied, on purpose (Ahmad, 2026-12-25: "Drop them yes"): a TRANSFER RECEIPT (`instapay-receipts/`) is the one document class
 * that can carry the payer's name, account and mobile, and a picture cannot be stripped of them. The payment itself is kept as data -
 * the payments erasure nulls the payer and keeps the amount, the date, the status and the transfer reference - so the legal record
 * survives without the person. Refund proofs (`instapay-refunds/`) are the same kind of payment proof and are left out for the same
 * reason. Product images, fonts, PWA icons, models and barcodes are media, not records.
 */
const EXCLUDED_DOCUMENT_FOLDERS = [
  'instapay-receipts/',
  'instapay-refunds/',
  'products/',
  'fonts/',
  'pwa/',
  'models/',
  'barcodes/',
] as const;

/** True for a document that is a record: a name relative to `stores/<storeId>/`. */
export function isArchivedDocument(relativeName: string): boolean {
  if (EXCLUDED_DOCUMENT_FOLDERS.some(f => relativeName.startsWith(f))) return false;
  return (
    RECORD_DOCUMENT_FOLDERS.some(f => relativeName.startsWith(f)) ||
    RECORD_DOCUMENT_PREFIXES.some(p => relativeName.startsWith(p))
  );
}
/** A store with more documents than this is refused rather than half-archived (fail closed; nothing is deleted). */
const MAX_FILES = 5_000;
const MAX_FILE_BYTES = 512 * 1024 * 1024;

export interface R2RecordsBucket {
  put(key: string, value: string | ArrayBuffer | Uint8Array): Promise<unknown>;
  get(
    key: string
  ): Promise<{ text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  list(opts?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size?: number }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

/** `at` is the row's own date (posted, expensed, ordered): the retention clock reads it. */
export type RecordRow = { t: 'journal' | 'expense' | 'purchase_order'; at: string | null } & Record<
  string,
  unknown
>;

export interface RecordsSource {
  /** The store's journal entries with their lines, as the archive stores them. */
  journal(): Promise<RecordRow[]>;
  expenses(): Promise<RecordRow[]>;
  purchaseOrders(): Promise<RecordRow[]>;
  /** Name and bytes of every document under the store's private folder. */
  documents(): Promise<Array<{ name: string; bytes: Uint8Array }>>;
  storeName(): Promise<string | null>;
}

interface RecordsFile {
  name: string;
  key: string;
  sha256: string;
  bytes: number;
}

interface RecordsManifest {
  version: 1;
  storeId: string;
  storeName: string | null;
  exportedAt: string;
  source: 'postgres';
  counts: { journal: number; expenses: number; purchaseOrders: number; files: number };
  /** The latest date any row carries: the archive may not be purged before this plus the retention years. */
  retainUntilMax: number | null;
  sha256: string;
  bytes: number;
  files: RecordsFile[];
}

// pq-allow(unused-export): imported by tests/unit/records-archive.test.ts
export class RecordsArchiveError extends Error {
  constructor(
    public readonly code: 'EXPORT_FAILED' | 'WOULD_SHRINK' | 'VERIFY_FAILED' | 'NO_BUCKET',
    message: string
  ) {
    super(message);
  }
}

export async function gzip(text: string): Promise<Uint8Array> {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
export async function gunzip(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const s = new Blob([buf as unknown as ArrayBuffer])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).text();
}
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export const retainUntil = (atMs: number): number => {
  const d = new Date(atMs);
  d.setUTCFullYear(d.getUTCFullYear() + ARCHIVE_RETENTION_YEARS);
  return d.getTime();
};

/** The latest date any archived row carries: the archive may not be purged before it plus the retention years. */
function latestAt(rows: RecordRow[]): number | null {
  let latest: number | null = null;
  for (const r of rows) {
    const at = r.at ? Date.parse(r.at) : NaN;
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest === null ? null : retainUntil(latest);
}

// pq-allow(unused-export): the store deletion's private-file purge reads it before it deletes an archived class
export async function readRecordsManifest(
  r2: R2RecordsBucket,
  storeId: string
): Promise<RecordsManifest | null> {
  const o = await r2.get(recordsManifestKey(storeId));
  return o ? (JSON.parse(await o.text()) as RecordsManifest) : null;
}

/**
 * Copy a store's accounting records and record documents into the archive. Throws `RecordsArchiveError` (never a partial success) so
 * the caller can fail the deletion closed. Returns the manifest, and `written: false` when an identical archive already exists.
 */
export async function exportRecordsToArchive(
  storeId: string,
  src: RecordsSource,
  r2: R2RecordsBucket | undefined,
  now: () => Date = () => new Date(),
  opts: { copyDocuments?: boolean } = {}
): Promise<{ manifest: RecordsManifest; written: boolean }> {
  const copyDocuments = opts.copyDocuments !== false;
  if (!r2) throw new RecordsArchiveError('NO_BUCKET', 'STORE_BACKUPS binding missing');
  let journal: RecordRow[];
  let expenses: RecordRow[];
  let purchaseOrders: RecordRow[];
  let documents: Array<{ name: string; bytes: Uint8Array }>;
  let storeName: string | null;
  try {
    [journal, expenses, purchaseOrders, documents, storeName] = await Promise.all([
      src.journal(),
      src.expenses(),
      src.purchaseOrders(),
      copyDocuments ? src.documents() : Promise.resolve([]),
      src.storeName(),
    ]);
  } catch (e) {
    throw new RecordsArchiveError('EXPORT_FAILED', `read failed: ${(e as Error).message}`);
  }
  if (copyDocuments && documents.length > MAX_FILES)
    throw new RecordsArchiveError(
      'EXPORT_FAILED',
      `${documents.length} documents is over ${MAX_FILES}`
    );
  const totalFileBytes = documents.reduce((n, d) => n + d.bytes.byteLength, 0);
  if (copyDocuments && totalFileBytes > MAX_FILE_BYTES)
    throw new RecordsArchiveError(
      'EXPORT_FAILED',
      `${totalFileBytes} bytes of documents is over the cap`
    );

  // The rows: one JSON object per line, in a stable order so a retry hashes the same.
  const rows = [...journal, ...expenses, ...purchaseOrders];
  const body = rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  const gz = await gzip(body);
  const digest = sha256(gz);

  const existing = await readRecordsManifest(r2, storeId);
  // A second pass (the rows, read inside the deletion's transaction) carries forward the files the first pass copied.
  const files: RecordsFile[] = copyDocuments ? [] : (existing?.files ?? []);
  if (existing) {
    const before =
      existing.counts.journal + existing.counts.expenses + existing.counts.purchaseOrders;
    if (rows.length < before)
      throw new RecordsArchiveError(
        'WOULD_SHRINK',
        `archive holds ${before} rows, this run would write ${rows.length}`
      );
    // Same rows and the same documents as last time: a retry is not a write.
    const fileCount = copyDocuments ? documents.length : existing.files.length;
    if (existing.sha256 === digest && existing.files.length === fileCount) {
      return { manifest: existing, written: false };
    }
  }

  // The documents, byte for byte, each hashed into the manifest. Written before the manifest, like the data object.
  try {
    for (const d of documents) {
      const key = recordsFileKey(storeId, d.name);
      await r2.put(key, d.bytes);
      files.push({ name: d.name, key, sha256: sha256(d.bytes), bytes: d.bytes.byteLength });
    }
    await r2.put(recordsDataKey(storeId), gz);
  } catch (e) {
    throw new RecordsArchiveError('EXPORT_FAILED', `write failed: ${(e as Error).message}`);
  }

  // Read back the data object and check it: the manifest must never claim a copy that is not there.
  const back = await r2.get(recordsDataKey(storeId));
  if (!back) throw new RecordsArchiveError('VERIFY_FAILED', 'data object missing after write');
  const readBack = new Uint8Array(await back.arrayBuffer());
  if (sha256(readBack) !== digest)
    throw new RecordsArchiveError('VERIFY_FAILED', 'data object checksum differs after write');
  if ((await gunzip(readBack)) !== body)
    throw new RecordsArchiveError(
      'VERIFY_FAILED',
      'data object does not decompress to the rows written'
    );

  const manifest: RecordsManifest = {
    version: 1,
    storeId,
    storeName,
    exportedAt: now().toISOString(),
    source: 'postgres',
    counts: {
      journal: journal.length,
      expenses: expenses.length,
      purchaseOrders: purchaseOrders.length,
      files: files.length,
    },
    retainUntilMax: latestAt(rows),
    sha256: digest,
    bytes: gz.byteLength,
    files,
  };
  await r2.put(recordsManifestKey(storeId), JSON.stringify(manifest));
  return { manifest, written: true };
}
