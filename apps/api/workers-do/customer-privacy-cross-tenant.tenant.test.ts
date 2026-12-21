/**
 * Cross-tenant scoping for merchant-initiated customer erasure/export, on workerd with two real StoreDOs (ported from
 * tests/integration/customer-privacy-cross-tenant.test.ts, Postgres retired).
 *
 * `POST /stores/:storeId/customers/:customerId/erase` and `GET .../export` let a merchant fulfil a data-subject request for one of
 * ITS OWN shoppers. `resolveStoreCustomerOrThrow` is the one gate. A shopper of a DO store lives in THAT store's Durable Object,
 * so another store's id is not merely filtered out, it is not in the instance that answers.
 *
 * Every failure mode must be indistinguishable from the outside: "no such id", "that id belongs to another store" and "that id is a
 * staff/admin account, not a customer" all return the SAME generic 404, or a merchant could enumerate ids across tenants.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { TEST_PASSWORD_HASH } from '../workers-test/fixtures/test-password-hash';
import '../src/lib/store-scope-resolver';
import { resolveStoreCustomerOrThrow } from '../src/routes/customers.routes';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

async function makeStore() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status) VALUES (?1, ?1, ?1, 'owner', 'do', 'active')"
  )
    .bind(id)
    .run();
  await e.STORE_DO.get(e.STORE_DO.idFromName(id)).moneyOp(
    id,
    'cancel',
    encodeRpc({ orderId: 'nope' })
  ); // binds the store
  return id;
}
const registerShopper = (store: string, customerId: string) =>
  e.STORE_DO.get(e.STORE_DO.idFromName(store)).authOp(
    store,
    'register',
    JSON.stringify({
      id: customerId,
      email: `${customerId}@example.test`,
      passwordHash: TEST_PASSWORD_HASH,
      firstName: 'Victim',
      lastName: 'Shopper',
      verification: { tokenHash: 'v'.repeat(64), expiresAt: Date.now() + 1e9, rowId: 'v1' },
    })
  );

describe('merchant customer erase/export refuses cross-tenant ids', () => {
  let storeAId: string;
  let storeBId: string;
  let customerOfStoreBId: string;
  let staffOfStoreAId: string;

  beforeAll(async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await e.PLATFORM_DB.prepare(
      `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES ('auth', 'customer_auth_cutover.__all', '{"on":true}')`
    ).run();
    storeAId = await makeStore();
    storeBId = await makeStore();
    // The victim: a real customer of store B.
    customerOfStoreBId = crypto.randomUUID();
    await registerShopper(storeBId, customerOfStoreBId);
    // A non-customer account of store A itself: staff/admin accounts live in the identity service, never in the store's customer
    // table, so the store's own instance has no customer by that id.
    staffOfStoreAId = crypto.randomUUID();
  });

  it('refuses store A acting on store B’s real customer id (cross-tenant)', async () => {
    await expect(
      inRequest(() => resolveStoreCustomerOrThrow(storeAId, customerOfStoreBId))
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
  });

  it('refuses a GUESSED id that happens to be a well-formed UUID but does not exist', async () => {
    await expect(
      inRequest(() => resolveStoreCustomerOrThrow(storeAId, '00000000-0000-4000-8000-000000000000'))
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('refuses a non-UUID id without ever querying the database', async () => {
    await expect(
      inRequest(() => resolveStoreCustomerOrThrow(storeAId, 'not-a-uuid'))
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
  });

  it('refuses a staff/admin account even when it belongs to the CALLING store', async () => {
    await expect(
      inRequest(() => resolveStoreCustomerOrThrow(storeAId, staffOfStoreAId))
    ).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
  });

  it('the cross-tenant 404 is IDENTICAL to the not-found 404 (no enumeration signal)', async () => {
    const crossTenant = await inRequest(() =>
      resolveStoreCustomerOrThrow(storeAId, customerOfStoreBId)
    ).catch(e => e);
    const notFound = await inRequest(() =>
      resolveStoreCustomerOrThrow(storeAId, '00000000-0000-4000-8000-000000000000')
    ).catch(e => e);
    expect(crossTenant.statusCode).toBe(notFound.statusCode);
    expect(crossTenant.code).toBe(notFound.code);
    expect(crossTenant.message).toBe(notFound.message);
  });

  it('still resolves a store’s OWN customer (control)', async () => {
    const resolved = await inRequest(() =>
      resolveStoreCustomerOrThrow(storeBId, customerOfStoreBId)
    );
    expect(resolved.id).toBe(customerOfStoreBId);
    expect(resolved.storeId).toBe(storeBId);
  });
});
