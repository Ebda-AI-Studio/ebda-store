/**
 * Migration 0013_billing_reminders_grace_kinds (Ruling BILLING-REMINDERS-REBUILD-1) REBUILDS `billing_reminders` once, WITHOUT any CHECK
 * on `kind` (the allowed kinds are validated in code). SQLite cannot drop a CHECK, so the migration creates a new table, copies,
 * drops the old one and renames. That is destructive by the expand-only rule; this test is the safeguard that is a test: the copy
 * must lose nothing.
 *
 * On an in-memory SQLite that holds production's shape BEFORE 0013 (migrations 0001..0012 in file order, with the old kind CHECK
 * on the table), real rows are written, 0013 is applied, and the table is compared row for row on EVERY column: same count, ids,
 * store ids, subscription ids, due dates, kinds and creation times. Then the old CHECK is gone, the unique and store indexes are
 * back, the foreign key to `stores` still cascades, `PRAGMA foreign_key_check` is clean, and the later migration (0014, which adds the
 * notice columns to the REBUILT table) applies on top. A copy that drops a row, a column or an index fails here.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { OLD_KIND_CHECK, withProductionKindCheck } from '../helpers/billing-reminders-prod-shape';

const DIR = new URL('../../packages/cf-schema/migrations/platform/', import.meta.url);
const files = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();
const M13 = files.find(f => f.startsWith('0013_billing_reminders_grace_kinds'))!;
const read = (f: string) => fs.readFileSync(new URL(f, DIR), 'utf8');

/** production before 0013: migrations 0001..0012 in file order, with 0001's old kind CHECK on billing_reminders */
function productionBefore0013() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of files.filter(f => f < M13))
    db.exec(f.startsWith('0001_init') ? withProductionKindCheck(read(f)) : read(f));
  return db;
}
const sqlOf = (db: DatabaseSync, name: string) =>
  (
    db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(name) as
      | { sql: string }
      | undefined
  )?.sql ?? '';
/** every column the table has at that moment, in id order */
const rows = (db: DatabaseSync) =>
  db.prepare(`SELECT * FROM billing_reminders ORDER BY id`).all() as Array<Record<string, unknown>>;
const insert = (
  db: DatabaseSync,
  id: string,
  store: string,
  sub: string,
  due: number,
  kind: string
) =>
  db
    .prepare(
      `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind) VALUES (?, ?, ?, ?, ?)`
    )
    .run(id, store, sub, due, kind);

describe('0013 rebuilds billing_reminders without a kind CHECK and without losing anything', () => {
  it('keeps every row and column; drops the CHECK; restores both indexes and the cascade; 0014 applies on top', () => {
    const db = productionBefore0013();
    // the live shape: the OLD kind CHECK refuses a grace kind
    expect(sqlOf(db, 'billing_reminders')).toContain(OLD_KIND_CHECK);
    for (const s of ['s1', 's2', 's3'])
      db.prepare(
        `INSERT INTO stores (id, name, slug, owner_id, status) VALUES (?, ?, ?, 'o', 'active')`
      ).run(s, s, s);
    // 60 real-shaped rows across three stores and every OLD kind, with distinct creation times
    const kinds = ['d7', 'd3', 'd1', 'd0', 'suspended'];
    for (let i = 0; i < 60; i++) {
      db.prepare(
        `INSERT INTO billing_reminders (id, store_id, subscription_id, due_at, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        `r-${String(i).padStart(3, '0')}`,
        ['s1', 's2', 's3'][i % 3],
        `sub-${i % 7}`,
        1_800_000_000_000 + i * 86_400_000,
        kinds[i % 5],
        1_700_000_000_000 + i
      );
    }
    expect(() => insert(db, 'x', 's1', 'sub-x', 1, 'grace_start')).toThrow(/constraint/i);
    const before = rows(db);
    expect(before).toHaveLength(60);
    expect(Object.keys(before[0]).sort()).toEqual([
      'created_at',
      'due_at',
      'id',
      'kind',
      'store_id',
      'subscription_id',
    ]);

    db.exec(read(M13));

    // lossless: every row identical on every column, same order by id
    expect(rows(db)).toEqual(before);
    // no CHECK at all on the rebuilt table; the DB accepts any kind (the code holds the line), the unique index still holds
    expect(sqlOf(db, 'billing_reminders')).not.toMatch(/CHECK/i);
    for (const k of ['grace_start', 'grace_d1', 'a-kind-a-later-stage-will-add'])
      insert(db, `new-${k}`, 's1', 'sub-new', 5, k);
    // both indexes are back, no leftover scratch table
    expect(sqlOf(db, 'billing_reminders_subscription_id_due_at_kind_key')).toMatch(/UNIQUE/i);
    expect(sqlOf(db, 'billing_reminders_store_id_idx')).toBeTruthy();
    expect(sqlOf(db, 'billing_reminders_new')).toBe('');
    expect(() => insert(db, 'dup', 's1', 'sub-new', 5, 'grace_start')).toThrow(
      /UNIQUE|constraint/i
    );
    // the foreign key still cascades: removing a store removes exactly its reminders
    const s2 = before.filter(r => r.store_id === 's2').length;
    db.prepare(`DELETE FROM stores WHERE id = 's2'`).run();
    expect(rows(db).filter(r => r.store_id === 's2')).toHaveLength(0);
    expect(rows(db)).toHaveLength(60 + 3 - s2);
    expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
    // the next migration adds the notice columns to the REBUILT table (0014 runs after 0013 on every database)
    for (const f of files.filter(f => f > M13)) db.exec(read(f));
    const cols = (
      db.prepare(`PRAGMA table_info("billing_reminders")`).all() as { name: string }[]
    ).map(c => c.name);
    expect(cols).toEqual(
      expect.arrayContaining(['notice_sent_at', 'notice_lease_until', 'notice_attempts'])
    );
  });

  it('is repeatable on a database that is already rebuilt (an applied-twice run changes nothing)', () => {
    const db = productionBefore0013();
    db.prepare(
      `INSERT INTO stores (id, name, slug, owner_id, status) VALUES ('s1','s','s','o','active')`
    ).run();
    insert(db, 'a', 's1', 'sub', 1, 'd3');
    db.exec(read(M13));
    const once = rows(db);
    db.exec(read(M13));
    expect(rows(db)).toEqual(once);
  });

  it('on a database that never had the CHECK (a fresh one) it is a plain copy', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    for (const f of files.filter(f => f < M13)) db.exec(read(f)); // generated 0001: no kind CHECK
    db.prepare(
      `INSERT INTO stores (id, name, slug, owner_id, status) VALUES ('s1','s','s','o','active')`
    ).run();
    insert(db, 'a', 's1', 'sub', 1, 'grace_start');
    const before = rows(db);
    db.exec(read(M13));
    expect(rows(db)).toEqual(before);
  });
});
