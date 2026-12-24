import { expect, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { eraseStorePlatformData } from '../src/cf/erasure/platform-subject';

it('keeps exact invite history during store erasure and leaves the other store unchanged on replay', async () => {
  const { PLATFORM_DB: db, TEST_PLATFORM_MIGRATIONS } = env as unknown as {
    PLATFORM_DB: D1Database;
    TEST_PLATFORM_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  };
  await applyD1Migrations(db, TEST_PLATFORM_MIGRATIONS);
  const now = 1_700_000_000_000;
  for (const id of ['retention-a', 'retention-b']) {
    await db
      .prepare(
        'INSERT INTO stores (id, name, slug, owner_id, created_at, updated_at) VALUES (?1, ?1, ?1, ?2, ?3, ?3)'
      )
      .bind(id, 'owner', now)
      .run();
  }
  const insert = db.prepare(
    'INSERT INTO staff_invites (id, store_id, email, status, expires_at, decided_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
  );
  await db.batch([
    insert.bind('a-pending', 'retention-a', 'pending@example.com', 'pending', now + 1000, null),
    insert.bind('a-used', 'retention-a', 'used@example.com', 'accepted', now + 1000, now - 1),
    insert.bind('b-pending', 'retention-b', 'other@example.com', 'pending', now + 1000, null),
  ]);
  const readBack = async () =>
    (
      await db
        .prepare(
          'SELECT id, email, status, decided_at FROM staff_invites WHERE store_id IN (?1, ?2) ORDER BY id'
        )
        .bind('retention-a', 'retention-b')
        .all()
    ).results;
  const expected = [
    {
      id: 'a-pending',
      email: 'erased-a-pending@anonymized.invalid',
      status: 'revoked',
      decided_at: now,
    },
    {
      id: 'a-used',
      email: 'erased-a-used@anonymized.invalid',
      status: 'accepted',
      decided_at: now - 1,
    },
    { id: 'b-pending', email: 'other@example.com', status: 'pending', decided_at: null },
  ];
  await eraseStorePlatformData(db, 'retention-a', now);
  expect(await readBack()).toEqual(expected);
  await eraseStorePlatformData(db, 'retention-a', now + 1);
  expect(await readBack()).toEqual(expected);
});
