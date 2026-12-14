import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// "Accept all clear products" answered 500 on every store served by its Durable Object: the bulk update filters on
// `flags: { isEmpty: true }` (a Postgres scalar-list filter) and the DO query engine refused it. The same filter drives the
// review list's "flagged only" view. Real StoreDO + the real service; only the queue client is replaced.
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));

import '../src/lib/store-scope-resolver';
import { bulkAcceptHighConfidence, listItems } from '../src/services/catalog-import.service';
import { storeDb } from '../src/lib/repo-factory';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const STORE = 'bulk-accept-store';
const JOB = 'job-1';

async function seed() {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
  const now = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'S', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(STORE, now)
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
  await stub.seed({
    store: { id: STORE, slug: STORE, name: STORE, currency: 'EGP', createdAt: now, updatedAt: now },
    products: [],
  });
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO catalog_import_jobs (id, store_id, status, expires_at) VALUES (?, ?, 'review', ?)`,
      JOB,
      STORE,
      now + 86_400_000
    );
    s.storage.sql.exec(
      `INSERT INTO catalog_import_files (id, job_id, store_id, storage_key, mime, size_bytes, sha256, original_name) VALUES ('f1', ?, ?, 'k', 'image/png', 1, 'x', 'a.png')`,
      JOB,
      STORE
    );
    // clear+confident, clear+unsure, flagged+confident, already accepted
    const rows: Array<[string, number, string, string]> = [
      ['i-clear', 0.95, '[]', 'pending'],
      ['i-unsure', 0.5, '[]', 'pending'],
      ['i-flagged', 0.99, '["price_unclear"]', 'pending'],
      ['i-done', 0.99, '[]', 'accepted'],
    ];
    for (const [id, conf, flags, status] of rows)
      s.storage.sql.exec(
        `INSERT INTO catalog_import_items (id, job_id, file_id, store_id, status, tags, confidence, flags, acknowledged, edited_fields) VALUES (?, ?, 'f1', ?, ?, '[]', ?, ?, '[]', '[]')`,
        id,
        JOB,
        STORE,
        status,
        conf,
        flags
      );
  });
}
const statuses = async () =>
  Object.fromEntries(
    (
      (await (
        await storeDb(STORE)
      ).catalogImportItem.findMany({
        where: { jobId: JOB },
        select: { id: true, status: true },
      })) as Array<{ id: string; status: string }>
    ).map(r => [r.id, r.status])
  );

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await seed();
});

describe('scalar-list filters on a Durable Object store (catalogue import)', () => {
  it('review list: flagged=true returns only the flagged item, flagged=false only the clear ones', async () => {
    const flagged = await listItems(STORE, JOB, { flagged: true });
    expect(flagged.items.map((i: { id: string }) => i.id)).toEqual(['i-flagged']);
    const clear = await listItems(STORE, JOB, { flagged: false });
    expect(clear.items.map((i: { id: string }) => i.id).sort()).toEqual([
      'i-clear',
      'i-done',
      'i-unsure',
    ]);
  });

  it('bulk accept: accepts exactly the confident, unflagged, pending item and reports 1', async () => {
    expect(await bulkAcceptHighConfidence(STORE, JOB)).toEqual({ accepted: 1 });
    expect(await statuses()).toEqual({
      'i-clear': 'accepted',
      'i-unsure': 'pending',
      'i-flagged': 'pending',
      'i-done': 'accepted',
    });
    expect(await bulkAcceptHighConfidence(STORE, JOB)).toEqual({ accepted: 0 });
  });

  it('has / hasSome / hasEvery / isEmpty behave like Postgres on a list column', async () => {
    const db = (await storeDb(STORE)) as any;
    const ids = async (flags: object) =>
      (
        (await db.catalogImportItem.findMany({
          where: { jobId: JOB, flags },
          select: { id: true },
        })) as Array<{ id: string }>
      )
        .map(r => r.id)
        .sort();
    expect(await ids({ has: 'price_unclear' })).toEqual(['i-flagged']);
    expect(await ids({ has: 'nope' })).toEqual([]);
    expect(await ids({ hasSome: ['nope', 'price_unclear'] })).toEqual(['i-flagged']);
    expect(await ids({ hasSome: [] })).toEqual([]);
    expect(await ids({ hasEvery: ['price_unclear'] })).toEqual(['i-flagged']);
    expect(await ids({ hasEvery: ['price_unclear', 'nope'] })).toEqual([]);
    expect(await ids({ hasEvery: [] })).toHaveLength(4);
    expect(await ids({ isEmpty: false })).toEqual(['i-flagged']);
  });
});
