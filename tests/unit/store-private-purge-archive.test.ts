/**
 * Ruling RECORDS-ARCHIVE-1: a store deletion's private-file purge deletes a class the records archive holds (tax papers, expense
 * receipts, import files) only when the archive holds it. The manifest is the proof; a missing one, or one that does not list the
 * file, stops the purge with nothing deleted. Media is not in the archive and needs no manifest.
 */
import { describe, it, expect, vi } from 'vitest';

const store = vi.hoisted(() => ({ bindings: {} as Record<string, unknown> | undefined }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => store.bindings }));

import { purgeStorePrivateFiles } from '@api/lib/store-media-purge';

const enc = (s: string) => new TextEncoder().encode(s);

class FakeBucket {
  objects = new Map<string, Uint8Array>();
  put(key: string, value: string | ArrayBuffer | Uint8Array): Promise<unknown> {
    this.objects.set(
      key,
      typeof value === 'string'
        ? enc(value)
        : value instanceof Uint8Array
          ? value
          : new Uint8Array(value)
    );
    return Promise.resolve();
  }
  get(key: string) {
    const v = this.objects.get(key);
    if (!v) return Promise.resolve(null);
    return Promise.resolve({
      text: async () => new TextDecoder().decode(v),
      arrayBuffer: async () => v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength),
    });
  }
  delete(keys: string | string[]): Promise<void> {
    for (const k of [keys].flat()) this.objects.delete(k);
    return Promise.resolve();
  }
  list(opts: { prefix?: string; cursor?: string; limit?: number } = {}) {
    const all = [...this.objects.keys()].filter(k => k.startsWith(opts.prefix ?? '')).sort();
    const from = opts.cursor ? all.indexOf(opts.cursor) + 1 : 0;
    const page = all.slice(from, from + (opts.limit ?? 1000));
    const truncated = from + page.length < all.length;
    return Promise.resolve({
      objects: page.map(key => ({ key })),
      truncated,
      ...(truncated ? { cursor: page[page.length - 1]! } : {}),
    });
  }
}

const STORE = 'store-a';
const PREFIX = `stores/${STORE}/`;
const MANIFEST = `records-archive/v1/manifests/${STORE}.json`;

function bucketWith(files: string[], manifest?: { names: string[] } | null) {
  const b = new FakeBucket();
  for (const name of files) b.objects.set(PREFIX + name, enc(name));
  if (manifest) {
    b.objects.set(
      MANIFEST,
      enc(
        JSON.stringify({
          storeId: STORE,
          counts: { journal: 0, expenses: 0, purchaseOrders: 0 },
          files: manifest.names.map(name => ({
            name,
            key: `records-archive/v1/files/${STORE}/${name}`,
          })),
        })
      )
    );
  }
  store.bindings = { STORE_BACKUPS: b };
  return b;
}

describe('the private-file purge and the records archive', () => {
  it('refuses to delete a tax paper when there is no archive at all', async () => {
    const b = bucketWith(['tax-documents/vat-2026.pdf']);
    await expect(purgeStorePrivateFiles(STORE, 'req-1', 'owner-1')).rejects.toThrow(
      /records archive does not hold/
    );
    expect([...b.objects.keys()]).toContain(`${PREFIX}tax-documents/vat-2026.pdf`);
  });

  it('refuses when the manifest does not list the file that is there', async () => {
    const b = bucketWith(['receipts/r1.jpg', 'tax-documents/vat-2026.pdf'], {
      names: ['receipts/r1.jpg'],
    });
    await expect(purgeStorePrivateFiles(STORE, 'req-1', 'owner-1')).rejects.toThrow(
      /does not hold 1 of 2/
    );
    expect([...b.objects.keys()]).toContain(`${PREFIX}tax-documents/vat-2026.pdf`);
  });

  it('deletes the whole folder once the archive holds every archived class, transfer receipts included', async () => {
    const b = bucketWith(
      [
        'tax-documents/vat-2026.pdf',
        'receipts/r1.jpg',
        'instapay-receipts/t1.jpg',
        'products/p.jpg',
      ],
      { names: ['tax-documents/vat-2026.pdf', 'receipts/r1.jpg'] }
    );
    const r = await purgeStorePrivateFiles(STORE, 'req-1', 'owner-1');
    expect(r.remaining).toBe(0);
    expect([...b.objects.keys()].filter(k => k.startsWith(PREFIX))).toEqual([]);
    // the archive itself is not under the store's folder and is never touched
    expect([...b.objects.keys()]).toContain(MANIFEST);
  });

  it('needs no manifest for a store that only ever had media', async () => {
    const b = bucketWith(['products/p.jpg', 'fonts/f.woff2']);
    const r = await purgeStorePrivateFiles(STORE, 'req-1', 'owner-1');
    expect(r.remaining).toBe(0);
    expect([...b.objects.keys()].filter(k => k.startsWith(PREFIX))).toEqual([]);
  });

  it('off a Worker there is no bucket and nothing is purged', async () => {
    store.bindings = undefined;
    expect(await purgeStorePrivateFiles(STORE, 'req-1', 'owner-1')).toEqual({
      erased: 0,
      remaining: 0,
    });
  });
});
