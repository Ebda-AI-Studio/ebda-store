/**
 * Migration 0011 (MFA-RESET-RULE-1222) has to land on a database that already has accounts: it may only add. This puts the database
 * back to what it was before 0011, writes a row, and applies the migration on top of it.
 */
import { describe, it, expect } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { seedUser } from './helpers';

const NAME = '0011_password_changed_at.sql';

const rowOf = async (id: string) =>
  (await env.DB.prepare(`SELECT * FROM users WHERE id = ?1`)
    .bind(id)
    .first<Record<string, unknown>>())!;

describe('migration 0011 on rows that already exist', () => {
  it('changes no value, leaves no date, and dates the next password write only', async () => {
    await env.DB.batch([
      env.DB.prepare(`DROP TRIGGER users_password_changed`),
      env.DB.prepare(`ALTER TABLE users DROP COLUMN password_changed_at`),
      env.DB.prepare(`DELETE FROM d1_migrations WHERE name = ?1`).bind(NAME),
    ]);
    const u = await seedUser();
    const before = await rowOf(u.id);

    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS ?? []);
    expect(await rowOf(u.id)).toEqual({ ...before, password_changed_at: null });

    await env.DB.prepare(`UPDATE users SET updated_at = ?2, phone = '01000000000' WHERE id = ?1`)
      .bind(u.id, new Date().toISOString())
      .run();
    expect((await rowOf(u.id)).password_changed_at).toBeNull();

    const started = Date.now();
    await env.DB.prepare(`UPDATE users SET password_hash = 'other' WHERE id = ?1`).bind(u.id).run();
    const at = (await rowOf(u.id)).password_changed_at as number;
    expect(Math.abs(at - started)).toBeLessThan(60_000);
  });
});
