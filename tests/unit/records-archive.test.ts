// @repo-wide-guard
/**
 * Ruling RECORDS-ARCHIVE-1: before a store deletion destroys the books, the expenses and the purchase orders, they are copied into a
 * write-once archive with a checksum and a manifest, together with the merchant's own record documents. The copy is one step in the
 * deletion, ordered before every destructive step, and it fails closed.
 *
 * One test per rule: (1) the archive is written before anything is deleted; (2) a failed copy stops the deletion; (3) no purge path
 * lists the archive tree; (4) the copied rows carry no personal fields. Plus the two guards that keep a retry from losing a longer
 * record: an identical archive is not rewritten, and a run that would write fewer rows is refused.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  RECORDS_ARCHIVE_PREFIX,
  isArchivedDocument,
  RecordsArchiveError,
  exportRecordsToArchive,
  recordsDataKey,
  recordsManifestKey,
  type R2RecordsBucket,
  type RecordRow,
  type RecordsSource,
} from '@api/lib/records-archive';
import { recordsSourceFromTx } from '@api/lib/records-archive-pg';

const ROOT = path.resolve(__dirname, '../..');

function fakeBucket(opts: { failPut?: string } = {}) {
  const store = new Map<string, Uint8Array>();
  const order: string[] = [];
  const bucket: R2RecordsBucket = {
    async put(key, value) {
      if (opts.failPut && key.includes(opts.failPut)) throw new Error('r2 down');
      order.push(key);
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      store.set(key, bytes);
      return undefined;
    },
    async get(key) {
      const b = store.get(key);
      if (!b) return null;
      return {
        text: async () => new TextDecoder().decode(b),
        arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
      };
    },
    async list(o) {
      const prefix = o?.prefix ?? '';
      const keys = [...store.keys()].filter(k => k.startsWith(prefix)).sort();
      return {
        objects: keys.map(k => ({ key: k, size: store.get(k)!.byteLength })),
        truncated: false,
      };
    },
  };
  return { bucket, store, order };
}

const rows = (): RecordRow[] => [
  { t: 'journal', at: '2026-03-01T10:00:00.000Z', id: 'je1', entryNumber: 'JE-1', lines: [] },
  { t: 'expense', at: '2026-04-02T10:00:00.000Z', id: 'ex1', expenseNumber: 'EX-1', total: 5000 },
  {
    t: 'purchase_order',
    at: '2026-05-03T10:00:00.000Z',
    id: 'po1',
    poNumber: 'PO-1',
    total: 9000,
  },
];

function source(over: Partial<RecordsSource> = {}): RecordsSource {
  return {
    journal: async () => [rows()[0]],
    expenses: async () => [rows()[1]],
    purchaseOrders: async () => [rows()[2]],
    documents: async () => [
      { name: 'tax/2026-vat.pdf', bytes: new TextEncoder().encode('%PDF tax') },
      { name: 'expenses/receipt-1.png', bytes: new TextEncoder().encode('png bytes') },
    ],
    storeName: async () => 'Shop A',
    ...over,
  };
}

describe('the archive is written, and written last', () => {
  it('writes the data object, every document, then the manifest that lists them with hashes', async () => {
    const { bucket, store, order } = fakeBucket();
    const { manifest, written } = await exportRecordsToArchive('store-a', source(), bucket);
    expect(written).toBe(true);
    expect(order[order.length - 1]).toBe(recordsManifestKey('store-a'));
    expect(store.has(recordsDataKey('store-a'))).toBe(true);
    expect(manifest.counts).toEqual({ journal: 1, expenses: 1, purchaseOrders: 1, files: 2 });
    expect(manifest.files.map(f => f.name).sort()).toEqual([
      'expenses/receipt-1.png',
      'tax/2026-vat.pdf',
    ]);
    for (const f of manifest.files) {
      expect(store.has(f.key)).toBe(true);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.bytes).toBeGreaterThan(0);
    }
    // the retention clock is the latest row plus the years, not the export date
    expect(manifest.retainUntilMax).toBe(Date.parse('2033-05-03T10:00:00.000Z'));
  });

  it('an identical retry writes nothing', async () => {
    const { bucket } = fakeBucket();
    await exportRecordsToArchive('store-a', source(), bucket);
    const second = await exportRecordsToArchive('store-a', source(), bucket);
    expect(second.written).toBe(false);
  });

  it('refuses to replace a longer archive with a shorter one', async () => {
    const { bucket } = fakeBucket();
    await exportRecordsToArchive('store-a', source(), bucket);
    await expect(
      exportRecordsToArchive('store-a', source({ expenses: async () => [] }), bucket)
    ).rejects.toBeInstanceOf(RecordsArchiveError);
  });
});

describe('a failed copy stops the deletion', () => {
  it('throws, and leaves no manifest behind', async () => {
    const { bucket, store } = fakeBucket({ failPut: 'records-archive/v1/data/' });
    await expect(exportRecordsToArchive('store-a', source(), bucket)).rejects.toMatchObject({
      code: 'EXPORT_FAILED',
    });
    expect(store.has(recordsManifestKey('store-a'))).toBe(false);
  });

  it('throws when no bucket is bound at all', async () => {
    await expect(exportRecordsToArchive('store-a', source(), undefined)).rejects.toMatchObject({
      code: 'NO_BUCKET',
    });
  });

  it('the deletion calls it before the first destructive statement', () => {
    const src = readFileSync(path.join(ROOT, 'apps/api/src/services/store.service.ts'), 'utf8');
    const archiveAt = src.indexOf(
      'await archiveStoreRecords(storeId, tx, { copyDocuments: false })'
    );
    // the documents are copied before the transaction even opens
    const documentsAt = src.indexOf(
      'await archiveStoreRecords(storeId, undefined, { copyDocuments: true })'
    );
    expect(documentsAt).toBeGreaterThan(0);
    expect(documentsAt).toBeLessThan(archiveAt);
    const firstDelete = src.indexOf('DELETE FROM public.reviews WHERE store_id');
    expect(archiveAt).toBeGreaterThan(0);
    expect(firstDelete).toBeGreaterThan(0);
    expect(archiveAt).toBeLessThan(firstDelete);
    // and before the fiscal archive's own cascade of deletes
    expect(archiveAt).toBeLessThan(src.indexOf('DELETE FROM public.orders WHERE store_id'));
  });
});

describe('what is a record and what is not', () => {
  it('copies tax papers, expense receipts and import files', () => {
    for (const name of [
      'tax-documents/2026-vat.pdf',
      'receipts/receipt-1.png',
      'catalogimport-job-1/products.csv',
    ])
      expect(isArchivedDocument(name)).toBe(true);
  });

  it('never copies a transfer receipt or a refund proof: a payer cannot be stripped out of a picture', () => {
    for (const name of [
      'instapay-receipts/abc.png',
      'instapay-refunds/ref.png',
      'products/photo.jpg',
      'fonts/cairo.woff2',
      'pwa/icon.png',
      'models/model.bin',
      'barcodes/x.png',
    ])
      expect(isArchivedDocument(name)).toBe(false);
  });

  it('the documents the source returns are filtered the same way', async () => {
    const { bucket, store } = fakeBucket();
    // a bucket that holds both a tax paper and a transfer receipt under the store's folder
    const listBucket = {
      ...bucket,
      async list() {
        return {
          objects: [
            { key: 'stores/store-a/tax-documents/vat.pdf' },
            { key: 'stores/store-a/instapay-receipts/abc.png' },
          ],
          truncated: false,
        };
      },
      async get(key: string) {
        return {
          text: async () => key,
          arrayBuffer: async () => new TextEncoder().encode(key).buffer as ArrayBuffer,
        };
      },
    };
    const src = recordsSourceFromTx(
      {
        journalEntry: { findMany: async () => [] },
        expense: { findMany: async () => [] },
        purchaseOrder: { findMany: async () => [] },
        store: { findUnique: async () => ({ name: 'Shop A' }) },
      } as never,
      'store-a',
      listBucket as never
    );
    const docs = await src.documents();
    expect(docs.map(d => d.name)).toEqual(['tax-documents/vat.pdf']);
    expect(store.size).toBe(0);
  });
});

describe('no purge path lists the archive tree', () => {
  it('the prefix is outside every purge and rotation prefix', () => {
    for (const p of [
      'stores/',
      'exports/',
      'store-do-backups/',
      'fiscal-archive/v1/',
      'audit-archive/',
    ])
      expect(RECORDS_ARCHIVE_PREFIX.startsWith(p)).toBe(false);
  });

  it('only the archive modules and their tests mention it', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === '.git' || name === 'docs') continue;
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|mjs|js)$/.test(name)) {
          if (readFileSync(full, 'utf8').includes('records-archive'))
            hits.push(path.relative(ROOT, full));
        }
      }
    };
    for (const d of ['apps', 'packages', 'scripts']) walk(path.join(ROOT, d));
    // The one place allowed to name the tree is the deletion path's call site.
    const allowed = (f: string) =>
      f.includes('lib/records-archive') ||
      f.includes('tests/unit/records-archive') ||
      f === 'apps/api/src/services/store.service.ts';
    expect(hits.filter(f => !allowed(f))).toEqual([]);
  });
});

describe('the copied rows carry no personal fields', () => {
  it('actor ids and the receipt OCR blob are left out, and the money fields are kept', async () => {
    const tx = {
      journalEntry: {
        findMany: async () => [
          {
            id: 'je1',
            entryNumber: 'JE-1',
            postedAt: new Date('2026-03-01T10:00:00Z'),
            source: 'manual',
            sourceId: null,
            status: 'posted',
            memo: 'VAT',
            memoAr: null,
            postedBy: 'user-123',
            lines: [
              {
                accountId: 'acc-1',
                debit: 1000,
                credit: 0,
                currency: 'EGP',
                fxRate: null,
                originalAmount: null,
                lineMemo: null,
                lineMemoAr: null,
                refTable: null,
                refId: null,
              },
            ],
          },
        ],
      },
      expense: {
        findMany: async () => [
          {
            id: 'ex1',
            expenseNumber: 'EX-1',
            supplierId: 'sup-1',
            expenseAccountId: 'acc-2',
            paidFromAccountId: 'acc-3',
            amount: 5000,
            taxAmount: 700,
            total: 5700,
            currency: 'EGP',
            fxRate: null,
            originalAmount: null,
            expenseDate: new Date('2026-04-02T10:00:00Z'),
            status: 'approved',
            receiptImageUrl: 'stores/store-a/expenses/receipt-1.png',
            ocrJson: { merchant: 'Mona', phone: '01000000000' },
          },
        ],
      },
      purchaseOrder: {
        findMany: async () => [
          {
            id: 'po1',
            supplierId: 'sup-1',
            poNumber: 'PO-1',
            status: 'received',
            expectedDate: null,
            receivedAt: new Date('2026-05-04T10:00:00Z'),
            subtotal: 8000,
            taxAmount: 1000,
            shippingCost: 0,
            total: 9000,
            currency: 'EGP',
            notes: null,
            notesAr: null,
            createdAt: new Date('2026-05-03T10:00:00Z'),
            createdBy: 'user-123',
            receivedBy: 'user-456',
            items: [
              {
                productId: 'p-1',
                variantId: null,
                qty: 2,
                qtyReceived: 2,
                unitCost: 4000,
                total: 8000,
                notes: null,
              },
            ],
          },
        ],
      },
      store: { findUnique: async () => ({ name: 'Shop A' }) },
    };
    const src = recordsSourceFromTx(tx as never, 'store-a', undefined);
    const [journal, expenses, purchaseOrders] = await Promise.all([
      src.journal(),
      src.expenses(),
      src.purchaseOrders(),
    ]);
    const all = JSON.stringify([...journal, ...expenses, ...purchaseOrders]);
    for (const personal of [
      'postedBy',
      'createdBy',
      'receivedBy',
      'ocrJson',
      'Mona',
      '01000000000',
    ])
      expect(all).not.toContain(personal);
    // and the record itself survives
    expect(all).toContain('JE-1');
    expect(all).toContain('5000');
    expect(all).toContain('PO-1');
    expect(JSON.parse(JSON.stringify(journal[0])).at).toBe('2026-03-01T10:00:00.000Z');
  });
});
