// Row 4089 on a REAL StoreDO (workerd SQLite): a shopper's picture, stored in the DO's sign-in table, is read back by the same
// call the image cleanup makes (storeRepo -> the DO's r2References). The unit tests of the cleanup use a stand-in for the DO.
import { describe, expect, it } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { CustomerAuthClient } from '../src/lib/customer-auth';
import { collectDoStoreReferencedKeys } from '../src/lib/r2-do-references';
import { TEST_PASSWORD_HASH } from '../workers-test/fixtures/test-password-hash';

const e = env as unknown as {
  STORE_DO: DurableObjectNamespace<StoreDO>;
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown;
};
const stub = (s: string) => e.STORE_DO.get(e.STORE_DO.idFromName(s));
const toKey = (url: string) =>
  url.startsWith('https://media.test/') ? url.slice('https://media.test/'.length) : null;

describe("a shopper's picture counts as a file in use", () => {
  it('is read back from the sign-in table of a real StoreDO', async () => {
    setCfBindings(e as unknown as CfBindings);
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    const id = 'avatar-ref-store';
    const now = Date.now();
    await e.PLATFORM_DB.prepare(
      "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
    )
      .bind(id, now)
      .run();
    await stub(id).seed({
      store: { id, slug: id, name: 'Shop', currency: 'EGP', createdAt: now, updatedAt: now },
      products: [],
    });
    await new CustomerAuthClient(id).call('register', {
      id: 'shopper-1',
      email: 'shopper@x.test',
      passwordHash: TEST_PASSWORD_HASH,
      firstName: 'A',
      lastName: 'B',
      verification: { tokenHash: 'h1', expiresAt: now + 3_600_000, rowId: 'v-1' },
    });
    // no upload path writes this column yet, so the address is written straight into the DO
    await runInDurableObject(stub(id), (d: StoreDO) => {
      (d as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec(
        "UPDATE _cauth_users SET avatar = 'https://media.test/avatars/shopper-1.jpg' WHERE id = 'shopper-1'"
      );
    });

    const keys = await collectDoStoreReferencedKeys(id, toKey);

    expect(keys && [...keys]).toContain('avatars/shopper-1.jpg');
  });
});
