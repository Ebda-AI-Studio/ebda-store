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
 *   records-archive/v1/files/<storeId>/<sha256>        the merchant's own record documents, byte for byte, keyed by their own hash
 *   records-archive/v1/manifests/<storeId>.json        written LAST: its presence means every object it lists was read back and verified
 *
 * NO PERSONAL FIELDS: the rows carry amounts, dates, references, statuses and lines. Actor ids (who posted, who created or received)
 * and the OCR blob of a receipt are left out on purpose; buyer and shopper data was never in these tables.
 * A transfer receipt is NOT copied: it is the one document class that can carry the payer's name, account and mobile, and a picture
 * cannot be stripped of them. `EXCLUDED_DOCUMENT_FOLDERS` is where that is decided, and the ruling says why.
 *
 * Write-once, by construction: a document's key is the hash of its own bytes, so writing a document can never overwrite different
 * bytes and a half-written object can never corrupt an earlier copy - a changed document is a new key, and the old bytes stay where
 * they are. A retry is refused if it would leave FEWER rows than the manifest records, and it carries forward every file the archive
 * already lists, so it can never rewrite the manifest smaller. Idempotent: a retry compares identity (each name with its hash), not
 * counts, and writes nothing when nothing changed.
 *
 * The manifest is only written after every object it lists has been read back and hashed, so its presence is a claim about what is
 * actually there, not about what was attempted.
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
/** Content-addressed: the key IS the hash of the bytes, so a write can never replace different bytes under the same name. */
// pq-allow(unused-export): imported by tests/unit/records-archive.test.ts
export const recordsFileKey = (storeId: string, sha256Hex: string) =>
  `${RECORDS_ARCHIVE_PREFIX}files/${storeId}/${sha256Hex}`;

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

  // This run's documents, each under the hash of its own bytes.
  const current: RecordsFile[] = documents.map(d => {
    const hash = sha256(d.bytes);
    return {
      name: d.name,
      key: recordsFileKey(storeId, hash),
      sha256: hash,
      bytes: d.bytes.byteLength,
    };
  });
  // Carry forward every file the archive already lists and this run did not re-copy: a second pass (the rows, read inside the
  // deletion's transaction) copies no documents, and a retry that no longer has a document still holds it. A retry therefore never
  // rewrites the manifest smaller, and the carried entry is verified below like every other one.
  const currentByName = new Map(current.map(f => [f.name, f]));
  const files: RecordsFile[] = [
    ...current,
    ...(existing?.files ?? []).filter(f => !currentByName.has(f.name)),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  if (existing) {
    const before =
      existing.counts.journal + existing.counts.expenses + existing.counts.purchaseOrders;
    if (rows.length < before)
      throw new RecordsArchiveError(
        'WOULD_SHRINK',
        `archive holds ${before} rows, this run would write ${rows.length}`
      );
    // Defence in depth: carrying the earlier entries forward makes this impossible, so a manifest that would list fewer files than
    // the one already there is a bug, and it is refused rather than written.
    const listed = new Set(files.map(f => f.name));
    const dropped = existing.files.map(f => f.name).filter(n => !listed.has(n));
    if (dropped.length)
      throw new RecordsArchiveError(
        'WOULD_SHRINK',
        `archive lists ${existing.files.length} files, this run would list ${files.length}: ${dropped.join(', ')}`
      );
    // Same rows and the same documents, by identity (each name with its hash) rather than by count: a retry is not a write.
    const sameDocuments =
      files.length === existing.files.length &&
      files.every(f => {
        const was = existing.files.find(x => x.name === f.name);
        return was !== undefined && was.sha256 === f.sha256;
      });
    if (existing.sha256 === digest && sameDocuments) {
      return { manifest: existing, written: false };
    }
  }

  // The documents, byte for byte, under their own hashes. Written before the manifest, like the data object.
  try {
    for (const f of current) await r2.put(f.key, documents.find(d => d.name === f.name)!.bytes);
    await r2.put(recordsDataKey(storeId), gz);
  } catch (e) {
    throw new RecordsArchiveError('EXPORT_FAILED', `write failed: ${(e as Error).message}`);
  }

  // Read back the data object AND every document the manifest is about to list, and hash them: the manifest must never claim a copy
  // that is not there, or bytes that are not those.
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
  for (const f of files) {
    const stored = await r2.get(f.key);
    if (!stored)
      throw new RecordsArchiveError('VERIFY_FAILED', `document ${f.name} missing after write`);
    const got = sha256(new Uint8Array(await stored.arrayBuffer()));
    if (got !== f.sha256)
      throw new RecordsArchiveError(
        'VERIFY_FAILED',
        `document ${f.name} checksum differs after write`
      );
  }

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
