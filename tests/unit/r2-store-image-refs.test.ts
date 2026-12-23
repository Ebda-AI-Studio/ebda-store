/**
 * Row 4087: an image the shop itself still uses (logo, favicon, app icon, share image ...) must never be deleted from R2, on
 * replace or by the weekly sweep. Those addresses sit in the registry's `stores` table, which is two places once Postgres is
 * gone: `store_profile` + `store_config` in the store database, and the D1 directory row. Both readers run for real here, over
 * the real schemas, so a column or a key the readers cannot use fails these tests rather than passing on a mock.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { r2ReferencesOp } from '../../packages/repo/src/do/job-ops-b';
import { openSqlite } from '../../packages/repo/test/diff-harness';
import { nodeSyncSql } from '../../packages/repo/test/node-sync-sql';

const STORE = '09b5dbd1-1774-49b5-b781-e06d0ee7b0fe';
const CDN = 'https://cdn.example.com';
const key = (name: string) => `stores/${STORE}/${name}`;
const url = (name: string) => `${CDN}/${key(name)}`;

const h = vi.hoisted(() => ({
  store: null as unknown as DatabaseSync,
  platform: null as unknown as DatabaseSync,
  doFails: false,
  d1Fails: false,
  bucket: [] as string[],
  deleted: [] as string[],
}));

vi.mock('@api/config', () => ({
  config: {
    storagePublicUrl: 'https://cdn.example.com',
    storageEndpoint: 'e',
    storageAccessKey: 'k',
    storageSecretKey: 's',
    storageBucket: 'b',
  },
}));
vi.mock('@ebda/database', () => ({
  prisma: {},
  currentStoreId: () => {
    throw new Error('no ambient store');
  },
  storeDirectory: async () => [{ id: STORE }],
  withoutHiddenStores: <T>(fn: () => T) => fn(),
}));
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => true }));
vi.mock('@api/lib/store-pg-gone', () => ({ storeHasNoDataHere: async () => false }));
vi.mock('@api/lib/platform-directory', () => ({ platformDb: () => ({}) }));
vi.mock('@api/services/platform/cutover', () => ({ platformFamilyOnD1: async () => true }));
vi.mock('@api/services/platform/billing-d1', () => ({
  d1All: async (sql: string, ...params: unknown[]) => {
    if (h.d1Fails) throw new Error('D1 unreachable');
    return h.platform.prepare(sql).all(...(params as never[]));
  },
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async () => ({
    backend: 'do',
    money: {
      r2References: async (a: Record<string, unknown>) => {
        if (h.doFails) throw new Error('DO unreachable');
        return r2ReferencesOp(nodeSyncSql(h.store), STORE, a);
      },
    },
  }),
}));
vi.mock('@api/services/storage.service', () => ({
  StorageService: {
    isAvailable: () => true,
    delete: async (k: string) => void h.deleted.push(k),
  },
}));
vi.mock('@api/lib/lazy-modules', () => ({
  loadS3: async () => ({
    ListObjectsV2Command: class {},
    DeleteObjectsCommand: class {
      constructor(public input: { Delete: { Objects: Array<{ Key: string }> } }) {}
    },
    S3Client: class {
      async send(cmd: { input?: { Delete: { Objects: Array<{ Key: string }> } } }) {
        if (cmd.input) {
          h.deleted.push(...cmd.input.Delete.Objects.map(o => o.Key));
          return {};
        }
        const LastModified = new Date(Date.now() - 10 * 86_400_000);
        return {
          Contents: h.bucket.map(Key => ({ Key, Size: 10, LastModified })),
          IsTruncated: false,
        };
      }
    },
  }),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: async () => 'sent' }));
vi.mock('@api/lib/inngest/client', () => ({
  inngest: { createFunction: (options: unknown, handler: unknown) => ({ options, handler }) },
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { r2OrphanSweep } from '@api/lib/inngest/functions/r2-orphan-sweep';
import { collectDoStoreReferencedKeys } from '@api/lib/r2-do-references';
import { R2_REFERENCE_COLUMNS } from '@api/lib/r2-references';
import { deleteR2ObjectIfOrphan, urlToR2Key } from '@api/services/r2-cleanup.service';

const STORES_COLUMNS = R2_REFERENCE_COLUMNS.filter(c => c.table === 'stores');
const names = (db: DatabaseSync, table: string) =>
  db
    .prepare(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map(r => String((r as { name: string }).name));

function platformSchema(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const dir = join(__dirname, '../../packages/cf-schema/migrations/platform');
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(join(dir, file), 'utf8'));
  return db;
}

const set = (db: DatabaseSync, table: string, column: string, value: string) =>
  db.prepare(`UPDATE "${table}" SET "${column}" = ?`).run(value);

beforeEach(() => {
  h.doFails = false;
  h.d1Fails = false;
  h.bucket = [];
  h.deleted.length = 0;
  h.store = openSqlite();
  h.store
    .prepare(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o')`
    )
    .run(STORE);
  h.store.prepare('INSERT OR REPLACE INTO store_config (store_id) VALUES (?)').run(STORE);
  h.platform = platformSchema();
  h.platform
    .prepare(`INSERT INTO stores (id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o')`)
    .run(STORE);
});

/** The logo and the favicon were one file; the logo has just been replaced, so only the favicon still names it. */
function replaceSharedLogo(db: DatabaseSync, table: string) {
  set(db, table, 'logo', url('new-logo.png'));
  set(db, table, 'favicon', url('shared.png'));
}
const remove = (name: string) => deleteR2ObjectIfOrphan(url(name), { ownerStoreId: STORE });

describe('the per-image cleanup on replace or remove (row 4087)', () => {
  it('keeps a file the favicon still uses after the logo that shared it is replaced', async () => {
    replaceSharedLogo(h.store, 'store_profile');
    await remove('shared.png');
    expect(h.deleted).toEqual([]);
  });

  it('keeps it when only the D1 directory row still names it', async () => {
    replaceSharedLogo(h.platform, 'stores');
    await remove('shared.png');
    expect(h.deleted).toEqual([]);
  });

  it('keeps the app icon and the share image', async () => {
    set(h.store, 'store_config', 'pwa_settings', JSON.stringify({ icon192: url('icon.png') }));
    set(h.store, 'store_profile', 'og_image', url('share.png'));
    await remove('icon.png');
    await remove('share.png');
    expect(h.deleted).toEqual([]);
  });

  const onAProduct = (name: string) => {
    h.store.exec('PRAGMA foreign_keys = OFF');
    h.store
      .prepare('INSERT INTO product_images (id, product_id, url) VALUES (?, ?, ?)')
      .run('img1', 'p1', url(name));
  };
  const banner = (name: string) => JSON.stringify({ heroSlides: [{ image: url(name) }] });

  it('keeps a logo that was also removed from a product', async () => {
    set(h.store, 'store_profile', 'logo', url('shared.png'));
    await remove('shared.png'); // the product picture is gone already; only the logo names the file
    expect(h.deleted).toEqual([]);
  });

  it('keeps a file a product still shows after the logo that shared it is replaced', async () => {
    set(h.store, 'store_profile', 'logo', url('new-logo.png'));
    onAProduct('shared.png');
    await remove('shared.png');
    expect(h.deleted).toEqual([]);
  });

  it('keeps a file a banner still shows after the logo that shared it is replaced', async () => {
    set(h.store, 'store_profile', 'logo', url('new-logo.png'));
    set(h.store, 'store_profile', 'layout_settings', banner('shared.png'));
    await remove('shared.png');
    expect(h.deleted).toEqual([]);
  });

  it('keeps a logo that was also the picture of a removed banner', async () => {
    set(h.store, 'store_profile', 'logo', url('shared.png'));
    set(h.store, 'store_profile', 'layout_settings', JSON.stringify({ heroSlides: [] }));
    await remove('shared.png');
    expect(h.deleted).toEqual([]);
  });

  it('still deletes a replaced logo nothing else uses, so the reads above succeeded', async () => {
    replaceSharedLogo(h.store, 'store_profile');
    await remove('old-logo.png');
    expect(h.deleted).toEqual([key('old-logo.png')]);
  });

  it.each(['doFails', 'd1Fails'] as const)('deletes nothing when a read fails (%s)', async flag => {
    h[flag] = true;
    await remove('old-logo.png');
    expect(h.deleted).toEqual([]);
  });

  it('deletes nothing when a registered column is missing from the store database', async () => {
    h.store.exec('ALTER TABLE store_profile DROP COLUMN og_image');
    await remove('old-logo.png');
    expect(h.deleted).toEqual([]);
  });
});

describe('every column of the shop itself has a reader without Postgres', () => {
  it('finds an address planted in each registered `stores` column', async () => {
    const profile = names(h.store, 'store_profile');
    for (const c of STORES_COLUMNS) {
      const table = profile.includes(c.column) ? 'store_profile' : 'store_config';
      const address = url(`${c.column}.png`);
      set(
        h.store,
        table,
        c.column,
        c.kind === 'json' ? JSON.stringify({ image: address }) : address
      );
    }
    const found = await collectDoStoreReferencedKeys(STORE, urlToR2Key);
    for (const c of STORES_COLUMNS) expect(found!.has(key(`${c.column}.png`)), c.column).toBe(true);
  });
});

describe('the weekly sweep (row 4087)', () => {
  const step = {
    run: async <T>(_id: string, fn: () => Promise<T>): Promise<T> =>
      JSON.parse(JSON.stringify(await fn())),
  };
  const sweep = () =>
    (r2OrphanSweep as unknown as { handler: (a: unknown) => Promise<unknown> }).handler({ step });

  beforeEach(() => {
    vi.stubEnv('R2_ORPHAN_SWEEP_APPLY', 'true');
    h.bucket = ['shared.png', 'icon.png', 'orphan.png'].map(key);
    replaceSharedLogo(h.store, 'store_profile');
    set(h.store, 'store_config', 'pwa_settings', JSON.stringify({ icon192: url('icon.png') }));
    set(h.platform, 'stores', 'logo', url('new-logo.png'));
  });

  it('keeps what the shop uses and deletes only the real orphan', async () => {
    await sweep();
    expect(h.deleted).toEqual([key('orphan.png')]);
  });

  it.each(['doFails', 'd1Fails'] as const)('deletes nothing when a read fails (%s)', async flag => {
    h[flag] = true;
    await expect(sweep()).rejects.toThrow(/unreachable/);
    expect(h.deleted).toEqual([]);
  });
});
