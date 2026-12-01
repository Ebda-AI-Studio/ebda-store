/**
 * Migration 0013_billing_reminders_grace_kinds widens the `kind` CHECK of `billing_reminders`. SQLite cannot alter a CHECK, so the
 * migration REBUILDS the table (CREATE _new, copy, DROP, RENAME). That is destructive by the expand-only rule, and the only
 * safeguard that is a test is this one: the copy must lose nothing.
 *
 * On an in-memory SQLite that holds production's shape BEFORE 0013 (every earlier migration, with the old kind CHECK), real rows
 * are written, 0013 is applied, and the table is compared row for row: same count, same ids, kinds, due dates and creation times;
 * the old CHECK is gone and the two new kinds are accepted; the unique index and the store index are back; the foreign key to
 * `stores` still cascades; `PRAGMA foreign_key_check` is clean. A copy that dropped a row, a column or an index fails here.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

const DIR = new URL('../../packages/cf-schema/migrations/platform/', import.meta.url);
const files = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();
const M13 = files.find(f => f.startsWith('0013_billing_reminders_grace_kinds'))!;
const OLD_CHECK = `CHECK ("kind" IN ('d7', 'd3', 'd1', 'd0', 'suspended'))`;
const NEW_CHECK_RE = /CHECK \("kind" IN \('d7', 'd3', 'd1', 'd0', 'suspended'[^)]*\)\)/;

/** production before 0013: every migration except 0013 itself, with 0001's kind CHECK as it was deployed */
function productionBefore0013() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of files) {
    if (f === M13) continue;
    let sql = fs.readFileSync(new URL(f, DIR), 'utf8');
    if (f.startsWith('0001_init')) sql = sql.replace(NEW_CHECK_RE, OLD_CHECK);
    db.exec(sql);
  }
  return db;
}
const sqlOf = (db: DatabaseSync, name: string) =>
  (
    db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(name) as
      | { sql: string }
      | undefined
  )?.sql ?? '';
const rows = (db: DatabaseSync) =>
  db
    .prepare(
      `SELECT id, store_id, subscription_id, due_at, kind, created_at FROM billing_reminders ORDER BY id`
    )
    .all() as Array<Record<string, unknown>>;

describe('0013 rebuilds billing_reminders without losing anything', () => {
  it('keeps every row, id, kind, date and timestamp; widens the CHECK; restores both indexes and the cascade', () => {
    const db = productionBefore0013();
    // the live shape: the OLD kind CHECK refuses a grace kind
    expect(sqlOf(db, 'billing_reminders')).toContain(OLD_CHECK);
    for (const s of ['s1', 's2', 's3'])
      db.prepare(
        `INSERT INTO stores (id, name, slug, owner_id, status) VALUES (?, ?, ?, 'o', 'active')`
      ).run(s, s, s);
    // 60 real-shaped rows across three stores and every old kind
    const kinds = ['d7', 'd3', 'd1', 'd0', 'suspended'];
    for (let i = 0; i < 60; i++) {
      const store = ['s1', 's2', 's3'][i % 3];
      db.prepare(
        `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        `r-${String(i).padStart(3, '0')}`,
        store,
        `sub-${i % 7}`,
        1_800_000_000_000 + i * 86_400_000,
        kinds[i % 5],
        1_700_000_000_000 + i
      );
    }
    expect(() =>
      db
        .prepare(
          `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind) VALUES ('x','s1','sub-x',1,'grace_start')`
        )
        .run()
    ).toThrow(/constraint/i);
    const before = rows(db);
    expect(before).toHaveLength(60);

    db.exec(fs.readFileSync(new URL(M13, DIR), 'utf8'));

    // lossless: row for row identical, same order by id
    expect(rows(db)).toEqual(before);
    // widened: the grace kinds are accepted, an unknown kind is still refused
    for (const k of ['grace_start', 'grace_d1'])
      db.prepare(
        `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind) VALUES (?, 's1', 'sub-new', 5, ?)`
      ).run(`new-${k}`, k);
    expect(() =>
      db
        .prepare(
          `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind) VALUES ('bad','s1','sub-new',6,'nonsense')`
        )
        .run()
    ).toThrow(/constraint/i);
    expect(sqlOf(db, 'billing_reminders')).not.toContain(OLD_CHECK);
    // both indexes are back, the table is not a leftover `_new`
    expect(sqlOf(db, 'billing_reminders_subscription_id_due_at_kind_key')).toMatch(/UNIQUE/i);
    expect(sqlOf(db, 'billing_reminders_store_id_idx')).toBeTruthy();
    expect(sqlOf(db, 'billing_reminders_new')).toBe('');
    // the unique index still refuses a duplicate (subscription, due date, kind)
    expect(() =>
      db
        .prepare(
          `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind) VALUES ('dup','s1','sub-new',5,'grace_start')`
        )
        .run()
    ).toThrow(/UNIQUE|constraint/i);
    // the foreign key still cascades: removing a store removes exactly its reminders
    const s2 = (before.filter(r => r.store_id === 's2') as unknown[]).length;
    db.prepare(`DELETE FROM stores WHERE id = 's2'`).run();
    expect(rows(db).filter(r => r.store_id === 's2')).toHaveLength(0);
    expect(rows(db)).toHaveLength(60 + 2 - s2);
    expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
  });

  it('is repeatable on a database that is already rebuilt (an applied-twice run changes nothing)', () => {
    const db = productionBefore0013();
    db.prepare(
      `INSERT INTO stores (id, name, slug, owner_id, status) VALUES ('s1','s','s','o','active')`
    ).run();
    db.prepare(
      `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind) VALUES ('a','s1','sub',1,'d3')`
    ).run();
    const migration = fs.readFileSync(new URL(M13, DIR), 'utf8');
    db.exec(migration);
    const once = rows(db);
    db.exec(migration);
    expect(rows(db)).toEqual(once);
  });
});
