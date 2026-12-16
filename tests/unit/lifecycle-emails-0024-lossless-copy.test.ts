/**
 * Migration 0024_lifecycle_email_first_delivered rebuilds `store_lifecycle_emails` once so its kind CHECK allows `first_delivered`
 * (register row 3244). SQLite cannot ALTER a CHECK, so it creates a new table, copies, drops and renames. That is destructive by
 * the expand-only rule; this test is the safeguard: the copy loses nothing, and the new kind is accepted while an unknown kind and
 * a bad status are still refused.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { LIFECYCLE_EMAIL_KINDS, LIFECYCLE_OPTOUT_KIND } from '@ebda/shared';

const DIR = new URL('../../packages/cf-schema/migrations/platform/', import.meta.url);
const files = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();
const M24 = files.find(f => f.startsWith('0024_lifecycle_email_first_delivered'))!;
const read = (f: string) => fs.readFileSync(new URL(f, DIR), 'utf8');

function before() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of files.filter(f => f < M24)) db.exec(read(f));
  db.exec(`INSERT INTO stores (id, name, slug, owner_id) VALUES ('s1', 'S', 's', 'o')`);
  return db;
}
const insert = (db: DatabaseSync, id: string, kind: string, status = 'sent') =>
  db
    .prepare(
      `INSERT INTO store_lifecycle_emails (id, store_id, kind, status, reason, created_at) VALUES (?, 's1', ?, ?, 'r', 1700000000000)`
    )
    .run(id, kind, status);

describe('migration 0024: lifecycle email kind first_delivered', () => {
  it('the table before it refuses the new kind (this is why the mail could never be sent)', () => {
    const db = before();
    expect(() => insert(db, 'x', 'first_delivered')).toThrow(/CHECK/i);
  });

  it('after it the new kind is accepted, an unknown kind and a bad status are still refused, and every old row survives', () => {
    const db = before();
    const old = ['add_products', 'first_order', 'optout'];
    old.forEach((k, i) => insert(db, `old${i}`, k, i === 1 ? 'skipped' : 'sent'));
    const snapshot = db.prepare(`SELECT * FROM store_lifecycle_emails ORDER BY id`).all();
    db.exec(read(M24));
    expect(db.prepare(`SELECT * FROM store_lifecycle_emails ORDER BY id`).all()).toEqual(snapshot);
    insert(db, 'new1', 'first_delivered');
    expect(() => insert(db, 'bad1', 'not_a_kind')).toThrow(/CHECK/i);
    expect(() => insert(db, 'bad2', 'first_order', 'weird')).toThrow(/CHECK/i);
    // one row per store and kind, and the store index is back
    expect(() => insert(db, 'dup', 'first_delivered')).toThrow(/UNIQUE/i);
    const idx = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'store_lifecycle_emails'`
      )
      .all()
      .map(r => (r as { name: string }).name);
    expect(idx).toEqual(
      expect.arrayContaining([
        'store_lifecycle_emails_store_id_kind_key',
        'store_lifecycle_emails_store_id_created_at_idx',
      ])
    );
    expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
  });

  it('every kind the code can record is allowed by the table', () => {
    const db = before();
    db.exec(read(M24));
    [...LIFECYCLE_EMAIL_KINDS, LIFECYCLE_OPTOUT_KIND].forEach((k, i) => insert(db, `k${i}`, k));
  });
});
