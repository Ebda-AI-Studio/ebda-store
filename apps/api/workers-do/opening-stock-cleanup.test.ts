// The clean-up after a failed opening stock, on a REAL store DO (SQLite) through the real services. The delete is chained as
// `.catch(() => undefined)` on a Durable Object write; the lazy query had no `catch`, so the clean-up never ran and a TypeError
// replaced the original error (the product / variant stayed, with 0 stock). Now: the row is gone and the ORIGINAL error comes back.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async () => true },
}));
// the plan ceiling reads a Postgres table that is gone in this lane; the clean-up under test does not depend on it
vi.mock('../src/services/plan-limit.service', async orig => ({
  ...(await orig<object>()),
  assertWithinLimit: async () => undefined,
}));
// the stock op refuses: the one thing the clean-up exists for
vi.mock('../src/lib/repo-factory', async orig => {
  const real = await orig<typeof import('../src/lib/repo-factory')>();
  return {
    ...real,
    storeStock: async (id: string) => {
      const stock = await real.storeStock(id);
      if (!stock) return stock;
      return new Proxy(stock, {
        get: (t, p, r) =>
          p === 'bulkSetInventory' || p === 'setVariantInventory'
            ? async () => {
                throw new Error('stock refused');
              }
            : Reflect.get(t, p, r),
      });
    },
  };
});

import '../src/lib/store-scope-resolver';
import { ProductService } from '../src/services/product.service';
import { VariantService } from '../src/services/variant.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  for (const key of [
    'customer_auth_cutover.__all',
    'platform_cutover.access',
    'platform_cutover.platform',
  ])
    await e.PLATFORM_DB.prepare(
      `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?1, '{"on":true}')`
    )
      .bind(key)
      .run();
});

const inRequest = <T>(fn: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), fn);

async function shop() {
  const id = crypto.randomUUID();
  const owner = `owner-${id}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, unknown>>
    );
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, ?2, 'do', 'active', ?3, ?3)"
  )
    .bind(id, owner, Date.now())
    .run();
  await stub.moneyOp(id, 'cancel', { orderId: 'nope' } as never).catch(() => undefined); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, ?)`,
    id,
    id,
    owner
  );
  return { id, q };
}

describe('a failed opening stock leaves nothing behind and returns the original error', () => {
  it('product', async () => {
    const s = await shop();
    await expect(
      inRequest(() =>
        ProductService.create(s.id, {
          name: 'Widget',
          price: 1000,
          inventory: 5,
          status: 'draft',
        } as never)
      )
    ).rejects.toThrow('stock refused');
    expect(await s.q('SELECT id FROM products WHERE store_id = ?', s.id)).toEqual([]);
  });

  it('variant', async () => {
    const s = await shop();
    const productId = crypto.randomUUID();
    await s.q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, 'Widget', 'widget', 1000, 0, 'draft')`,
      productId,
      s.id
    );
    await expect(
      inRequest(() =>
        VariantService.createVariant(s.id, productId, { optionValueIds: [], inventory: 5 })
      )
    ).rejects.toThrow('stock refused');
    expect(await s.q('SELECT id FROM product_variants WHERE product_id = ?', productId)).toEqual(
      []
    );
    // the product itself is untouched
    expect(await s.q('SELECT id FROM products WHERE id = ?', productId)).toHaveLength(1);
  });
});
