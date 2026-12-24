// One live store on a real StoreDO (SQLite) for tests that call a service the way the Worker does: the store is in the D1
// directory, the platform families are on D1, and any Postgres call throws POSTGRES_REMOVED. Used by the tests copied here
// from tests/integration (row 1083).
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const stubFor = (store: string) => e.STORE_DO.get(e.STORE_DO.idFromName(store));

// pq-allow(unused-export): imported by the workers-do test files, which the guard does not count as importers
export async function setUpPlatform(): Promise<void> {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  for (const f of ['billing', 'access', 'platform'])
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
  setCfBindings(e as unknown as CfBindings);
}

/** Run one statement inside the store's own SQLite database. */
export const sql = <T = Record<string, unknown>>(store: string, text: string, ...p: unknown[]) =>
  runInDurableObject(
    stubFor(store),
    (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]
  );

// pq-allow(unused-export): imported by the workers-do test files, which the guard does not count as importers
export async function liveStore(id: string): Promise<void> {
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, plan) VALUES (?1, 'Shop', ?1, 'owner-moved', 'do', 'enterprise')"
  )
    .bind(id)
    .run();
  await stubFor(id).moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, writes nothing)
  await sql(
    id,
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-moved')`,
    id,
    id
  );
}

/** The wrapper the Worker puts around every request. */
export const inStore = <T>(id: string, fn: () => Promise<T>) =>
  runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () => runInStoreScope(id, fn)
  );
