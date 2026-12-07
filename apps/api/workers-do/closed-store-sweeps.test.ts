import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { purgeSearchLogAcrossStores } from '../src/services/search-log.service';
import { purgeReplaceBackupsAcrossStores } from '../src/services/catalogue-replace-backup.service';
import { webhookDeliveryPurge } from '../src/lib/inngest/functions/webhook-delivery';
import { inlineStep } from '../src/lib/jobs/step-adapter';
import { isStoreClosedError } from '../src/lib/jobs/store-gone';
import { AppError } from '../src/middleware/error-handler';
import '../src/lib/store-scope-resolver'; // installs the real D1 store directory, as the Worker does

// Production 2026-12-01..07 (EBDA-API-25, EBDA-API-1Z): a deleted store's Durable Object is CLOSED (Ruling NZ-D15: kept as a
// retained legal record, every write answers 410 STORE_CLOSED). The daily retention sweeps list stores with `includeDeleted`,
// reached the closed DO, got AppError STORE_CLOSED and failed the whole job every day. A closed store is an expected skip
// (counted); every OTHER per-store error still fails the job loudly.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
const OLD_DAY = 86_400_000; // 1970-01-02: far past any retention window

async function doStore(id: string) {
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, 'Shop', ?1, 'owner-sweep', 'do')"
  )
    .bind(id)
    .run();
  const stub = stubFor(id);
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-sweep')`,
      id,
      id
    );
    s.storage.sql.exec(
      `INSERT INTO search_query_daily (id, store_id, date, term, searches, zero_results, last_result_count, updated_at)
       VALUES ('old-row', ?, ?, 'old term', 1, 0, 3, ?)`,
      id,
      OLD_DAY,
      OLD_DAY
    );
  });
  return stub;
}
/** What StoreService.delete does to the DO and the directory, without the fiscal archive. */
async function deleteStore(id: string) {
  const r = (await stubFor(id).closeIfNoMoneyInFlight(id)) as {
    ok: boolean;
    data: { closed?: true };
  };
  expect(r.data.closed).toBe(true);
  await e.PLATFORM_DB.prepare('UPDATE stores SET deleted_at = 1700000000000 WHERE id = ?1')
    .bind(id)
    .run();
}
const oldRows = (id: string) =>
  runInDurableObject(stubFor(id), (_i, s) =>
    Number(s.storage.sql.exec('SELECT count(*) AS n FROM search_query_daily').one().n)
  );

const LIVE = '5c1a0000-0000-4000-8000-000000000001';
const CLOSED = '5c1a0000-0000-4000-8000-000000000002';

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  // production shape: every platform family on D1, the store analytics family served by each DO
  for (const f of ['billing', 'access', 'platform', 'analytics'])
    await e.PLATFORM_DB.prepare(
      'INSERT INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
  await doStore(LIVE);
  await doStore(CLOSED);
  await deleteStore(CLOSED);
});

describe('the predicate', () => {
  it('matches the closed-store refusal only', () => {
    expect(isStoreClosedError(new AppError(410, 'STORE_CLOSED', 'store is closed'))).toBe(true);
    expect(isStoreClosedError(new AppError(404, 'STORE_NOT_FOUND', 'x'))).toBe(false);
    expect(isStoreClosedError(new AppError(410, 'STORE_STORAGE_REMOVED', 'x'))).toBe(false);
    expect(isStoreClosedError(new AppError(503, 'UNAVAILABLE', 'x'))).toBe(false);
    expect(isStoreClosedError(new Error('store is closed'))).toBe(false);
    expect(isStoreClosedError(null)).toBe(false);
  });
});

describe('daily per-store sweeps over a live store and a closed (deleted) store', () => {
  it('search-log purge: live store purged, closed store skipped and counted, nothing failed', async () => {
    const r = await purgeSearchLogAcrossStores();
    expect(r).toEqual({ purged: 1, failedStores: 0, skippedClosed: 1 });
    expect(await oldRows(LIVE)).toBe(0);
    // RETENTION FACT (reported, not hidden): the closed store's old row is still there. Only the closed-store wipe
    // (NZ-D15B, not merged) deletes it; this sweep cannot write to a closed DO.
    expect(await oldRows(CLOSED)).toBe(1);
  });

  it('replace-backup purge: a closed store in the id list never fails the sweep', async () => {
    // (it writes only when a backup is due, so a store with none is not even touched: skippedClosed counts the ones that were)
    const r = await purgeReplaceBackupsAcrossStores({ storeIds: [LIVE, CLOSED] });
    expect(r.failedStores).toBe(0);
  });

  it('webhook-delivery purge job: succeeds (it used to throw "1 store(s) failed")', async () => {
    const step = inlineStep({ dispatch: async () => undefined });
    const out = await webhookDeliveryPurge.handler({
      event: { name: 'cron', data: {} },
      step,
      runId: 'r1',
      attempt: 1,
    } as never);
    expect(out).toMatchObject({ failed: 0, skippedClosed: 1 });
  });

  it('MUTATION GUARD: a non-closed error on one store still fails the job loudly', async () => {
    // a different refusal from a store's DO: the writer answers 503, the job must still throw
    const real = e.STORE_DO.get.bind(e.STORE_DO);
    const spy = vi.spyOn(e.STORE_DO, 'get').mockImplementation(((id: DurableObjectId) => {
      const stub = real(id) as any;
      return new Proxy(stub, {
        get: (t, k) =>
          k === 'mutate'
            ? async () => ({ ok: false, code: 'BOOM', status: 503, message: 'down' })
            : t[k],
      });
    }) as never);
    try {
      const step = inlineStep({ dispatch: async () => undefined });
      await expect(
        webhookDeliveryPurge.handler({
          event: { name: 'cron', data: {} },
          step,
          runId: 'r2',
          attempt: 1,
        } as never)
      ).rejects.toThrow(/store\(s\) failed/);
    } finally {
      spy.mockRestore();
    }
  });
});
