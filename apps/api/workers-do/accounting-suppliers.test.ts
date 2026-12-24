import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import '../src/lib/store-scope-resolver';
import '../src/services/platform/router';
import { encodeRpc } from '@ebda-src/repo';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import {
  createSupplier,
  getSupplier,
  listSuppliers,
  softDeleteSupplier,
  updateSupplier,
} from '../src/services/accounting/supplier.service';
import type { StoreDO } from '../src/cf/store-do/store-do';

// RETIRE-PG (row 1083, group ACCOUNTING-2): the supplier service on the PRODUCTION runtime (real StoreDO + D1 directory; a Prisma call is
// POSTGRES_REMOVED). Ports, case by case:
//   accounting/supplier-service.test.ts      (1) -> "supplier service"
//   accounting/supplier-route-clear.test.ts  (3) -> workers-test/supplier-route-clear.test.ts (over HTTP, through the real PATCH handler)
// plus the two-store check (D09-033) that the Postgres file never had.
const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
const inStore = <T>(id: string, fn: () => Promise<T>) =>
  runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () => runInStoreScope(id, fn)
  );

async function liveStore(id: string) {
  await e.PLATFORM_DB.prepare(
    "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, plan) VALUES (?1, 'Shop', ?1, 'owner-sup', 'do', 'enterprise')"
  )
    .bind(id)
    .run();
  const stub = stubFor(id);
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store (a refusal, writes nothing)
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner-sup')`,
      id,
      id
    );
  });
}

beforeAll(async () => {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  process.env.STORE_CREATE_ON_DO = '1';
  for (const f of ['billing', 'access', 'platform'])
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"at":1}\')'
    )
      .bind(`m-${f}`, `platform_cutover.${f}`)
      .run();
  setCfBindings(e as unknown as CfBindings);
});

const S = (n: number) => `5f000000-0000-4000-8000-0000000008${String(n).padStart(2, '0')}`;

describe('supplier service (supplier-service)', () => {
  it('creates, lists, reads and soft-deletes', async () => {
    const store = S(1);
    await liveStore(store);
    const a = await inStore(store, () =>
      createSupplier({
        storeId: store,
        name: 'Acme Pkg',
        nameAr: 'أكمي للتغليف',
        email: 'sales@acme.test',
      })
    );
    expect(a.isActive).toBe(true);
    expect(
      (await inStore(store, () => listSuppliers(store))).find(s => s.id === a.id)
    ).toBeDefined();
    expect((await inStore(store, () => getSupplier(store, a.id)))?.name).toBe('Acme Pkg');
    await inStore(store, () => softDeleteSupplier(store, a.id));
    expect(
      (await inStore(store, () => listSuppliers(store))).find(s => s.id === a.id)
    ).toBeUndefined();
  });

  it('two stores: a supplier is never listed, read, edited or deleted from the other store', async () => {
    const [a, b] = [S(2), S(3)];
    await liveStore(a);
    await liveStore(b);
    const mine = await inStore(a, () => createSupplier({ storeId: a, name: 'Only A' }));
    expect(await inStore(b, () => listSuppliers(b))).toEqual([]);
    expect(await inStore(b, () => getSupplier(b, mine.id))).toBeNull();
    await expect(
      inStore(b, () => updateSupplier(b, mine.id, { name: 'Hijack' }))
    ).rejects.toMatchObject({
      code: 'SUPPLIER_NOT_FOUND',
    });
    expect((await inStore(a, () => getSupplier(a, mine.id)))?.name).toBe('Only A');
  });
});
