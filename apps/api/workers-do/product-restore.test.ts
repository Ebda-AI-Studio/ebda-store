import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { createDoClient, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// The admin's Undo after a product delete (ProductService.restore) on the REAL store DO (SQLite). The service reads and
// writes through the same prisma-lite client used here: (1) the lookup is tenant-scoped, so store B's id is invisible to
// store A; (2) `deletedAt: { not: null }` finds only a soft-deleted row; (3) SKU uniqueness is PARTIAL (live rows only), so
// a live product can hold the deleted one's SKU, and clearing deletedAt then violates the index: the reason restore
// checks for a live holder first (409 SKU_TAKEN) instead of surfacing a raw SQLite error.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const A = 'restore-a';
const B = 'restore-b';
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
const clientFor = (store: string) => {
  const stub = stubFor(store);
  return createDoClient(
    q => stub.query(store, q as never),
    m => stub.mutate(store, m as never)
  ) as any;
};

async function seed(store: string) {
  const stub = stubFor(store);
  await stub.moneyOp(store, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, sku, deleted_at)
       VALUES (?, ?, 'Deleted', ?, 1000, 5, 'active', 'SKU-1', '2026-11-01T00:00:00.000Z')`,
      `del-${store}`,
      store,
      `deleted-${store}`
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, sku)
       VALUES (?, ?, 'Live', ?, 1000, 5, 'active', 'SKU-1')`,
      `live-${store}`,
      store,
      `live-${store}`
    );
  });
}

describe('product restore on the store DO', () => {
  it('finds only a soft-deleted row of its own store; store B cannot see store A rows; a live row is not found', async () => {
    await seed(A);
    await seed(B);
    const a = clientFor(A);
    const b = clientFor(B);
    const where = (id: string, storeId: string) => ({ id, storeId, deletedAt: { not: null } });
    expect(await a.product.findFirst({ where: where(`del-${A}`, A) })).toMatchObject({
      id: `del-${A}`,
    });
    expect(await b.product.findFirst({ where: where(`del-${A}`, B) })).toBeNull(); // another store's id
    expect(await a.product.findFirst({ where: where(`live-${A}`, A) })).toBeNull(); // not deleted
  });

  it('a live product holding the SKU is found by the restore pre-check, and clearing deletedAt anyway hits the unique index', async () => {
    const a = clientFor(A);
    const holder = await a.product.findFirst({
      where: { storeId: A, sku: 'SKU-1', deletedAt: null },
      select: { id: true },
    });
    expect(holder).toMatchObject({ id: `live-${A}` });
    // without the pre-check the write would fail with a raw unique violation (a 500), which is why the service checks first
    await expect(
      a.product.update({ where: { id: `del-${A}`, storeId: A }, data: { deletedAt: null } })
    ).rejects.toThrow();
    expect(
      await a.product.findFirst({ where: { id: `del-${A}`, storeId: A, deletedAt: { not: null } } })
    ).not.toBeNull();
  });

  it('once nobody live holds the SKU the restore write succeeds and the row is live again; a second lookup finds nothing', async () => {
    const a = clientFor(A);
    await a.product.update({
      where: { id: `live-${A}`, storeId: A },
      data: { deletedAt: new Date() },
    });
    const free = await a.product.findFirst({
      where: { storeId: A, sku: 'SKU-1', deletedAt: null },
    });
    expect(free).toBeNull();
    await a.product.update({ where: { id: `del-${A}`, storeId: A }, data: { deletedAt: null } });
    expect(
      await a.product.findFirst({ where: { id: `del-${A}`, storeId: A, deletedAt: { not: null } } })
    ).toBeNull(); // second restore: 404 upstream
    expect(
      await a.product.findFirst({ where: { id: `del-${A}`, storeId: A, deletedAt: null } })
    ).toMatchObject({ id: `del-${A}` });
  });
});
