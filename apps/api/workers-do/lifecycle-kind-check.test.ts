import { describe, expect, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { LIFECYCLE_EMAIL_KINDS, LIFECYCLE_OPTOUT_KIND } from '@ebda/shared';

// Register row 3244 (store#1489 review): the live D1 table's CHECK refused the new kind `first_delivered`, so the mail could never
// be recorded or sent. Real D1 with the platform migrations applied: every kind the code records must insert.
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };

describe('store_lifecycle_emails accepts every lifecycle kind (workerd + D1)', () => {
  it('inserts each kind, including first_delivered, once per store', async () => {
    await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
    await e.PLATFORM_DB.prepare(
      `INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES ('lk-1', 'lk', 'lk', 'owner', 'do', 'active', 1, 1)`
    ).run();
    for (const kind of [...LIFECYCLE_EMAIL_KINDS, LIFECYCLE_OPTOUT_KIND])
      await e.PLATFORM_DB.prepare(
        `INSERT INTO store_lifecycle_emails (id, store_id, kind, status) VALUES (?1, 'lk-1', ?2, 'sent')`
      )
        .bind(`id-${kind}`, kind)
        .run();
    const n = await e.PLATFORM_DB.prepare(
      `SELECT COUNT(*) AS n FROM store_lifecycle_emails WHERE store_id = 'lk-1'`
    ).first<{ n: number }>();
    expect(n!.n).toBe(LIFECYCLE_EMAIL_KINDS.length + 1);
    // the status CHECK stays (the kind is validated in code, see lifecycle-emails.test.ts)
    await expect(
      e.PLATFORM_DB.prepare(
        `INSERT INTO store_lifecycle_emails (id, store_id, kind, status) VALUES ('bad', 'lk-1', 'x', 'weird')`
      ).run()
    ).rejects.toThrow();
  });
});
