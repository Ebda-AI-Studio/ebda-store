/**
 * Migration 0024_lifecycle_email_first_delivered rebuilds `store_lifecycle_emails` once, WITHOUT a CHECK on `kind` (the kinds are
 * validated in code), so the new kind `first_delivered` can be recorded (register row 3244). SQLite cannot ALTER a CHECK, so it
 * creates a new table, copies, drops and renames. That is destructive by the expand-only rule (Ahmad approved:
 * MIGRATION-0024-REBUILD-1216); this test is the safeguard: the copy loses nothing, the new kind is accepted, the status CHECK
 * and the one-row-per-kind rule stay, the file can run twice, and a shop that already got the first-order referral ask is
 * marked so it does not get the first-delivered one.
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
  db.exec(`INSERT INTO stores (id, name, slug, owner_id) VALUES ('s2', 'T', 't', 'o')`);
  return db;
}
const insert = (db: DatabaseSync, id: string, kind: string, status = 'sent', store = 's1') =>
  db
    .prepare(
      `INSERT INTO store_lifecycle_emails (id, store_id, kind, status, reason, created_at) VALUES (?, ?, ?, ?, 'r', 1700000000000)`
    )
    .run(id, store, kind, status);

describe('migration 0024: lifecycle email kind first_delivered', () => {
  it('the table before it refuses the new kind (this is why the mail could never be sent)', () => {
    const db = before();
    expect(() => insert(db, 'x', 'first_delivered')).toThrow(/CHECK/i);
  });

  it('after it the new kind is accepted, every old row survives column for column, the status CHECK and one row per kind stay', () => {
    const db = before();
    ['add_products', 'first_order', 'optout'].forEach((k, i) =>
      insert(db, `old${i}`, k, i === 1 ? 'skipped' : 'sent')
    );
    const snapshot = db.prepare(`SELECT * FROM store_lifecycle_emails ORDER BY id`).all();
    db.exec(read(M24));
    const after = db.prepare(`SELECT * FROM store_lifecycle_emails ORDER BY id`).all();
    expect(after).toEqual(snapshot); // the s1 first_order row was 'skipped': no backfill row for it
    insert(db, 'new1', 'first_delivered');
    expect(() => insert(db, 'bad2', 'first_order', 'weird')).toThrow(/CHECK/i);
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

  it('a shop that already got the first-order referral ask gets a skipped first_delivered row; one that did not, none', () => {
    const db = before();
    insert(db, 'a', 'first_order', 'sent', 's1');
    insert(db, 'b', 'first_order', 'skipped', 's2');
    db.exec(read(M24));
    const rows = db
      .prepare(
        `SELECT store_id, status, reason FROM store_lifecycle_emails WHERE kind = 'first_delivered'`
      )
      .all();
    expect(rows).toEqual([
      { store_id: 's1', status: 'skipped', reason: 'before_first_delivered_mail' },
    ]);
  });

  it('can run twice: the second run changes nothing', () => {
    const db = before();
    insert(db, 'a', 'first_order', 'sent', 's1');
    db.exec(read(M24));
    const once = db
      .prepare(`SELECT store_id, kind, status FROM store_lifecycle_emails ORDER BY id`)
      .all();
    db.exec(read(M24));
    expect(
      db.prepare(`SELECT store_id, kind, status FROM store_lifecycle_emails ORDER BY id`).all()
    ).toEqual(once);
  });

  it('every kind the code can record is allowed by the table', () => {
    const db = before();
    db.exec(read(M24));
    [...LIFECYCLE_EMAIL_KINDS, LIFECYCLE_OPTOUT_KIND].forEach((k, i) => insert(db, `k${i}`, k));
  });
});
