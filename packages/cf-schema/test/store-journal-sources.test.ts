import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { expectThrows, migrationFiles, openDb } from './helpers';

/**
 * StoreDO 0007 (Ruling PAYOUT-SCHEMA-1): journal_entries.source gains 'gateway_payout', 'cod_remittance', 'bank_import'.
 * SQLite cannot alter a CHECK, so the table is REBUILT, and dropping the parent cascades into journal_lines (and nulls
 * bank_transactions.matched_journal_entry_id) even with foreign keys deferred. These tests run the real file against a
 * store that already holds ledger rows and prove nothing is lost and the new schema equals a fresh database's.
 */
const files = migrationFiles('store');
const M0007 = files.find(f => f.endsWith('0007_journal_sources.sql'))!;
const NEW_SOURCES = ['gateway_payout', 'cod_remittance', 'bank_import'];

/** A production StoreDO as it is today: every migration BEFORE 0007, with the OLD source CHECK (0001 is regenerated). */
function beforeMigration(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of files.filter(f => f < M0007)) {
    // 0001 is regenerated from the Prisma enum, so a fresh database already has the wide CHECK: narrow it back to what
    // production has today (the 8 original sources)
    const sql = fs
      .readFileSync(f, 'utf8')
      .replace(`, 'gateway_payout', 'cod_remittance', 'bank_import'`, '');
    db.exec(sql);
  }
  return db;
}

function seed(db: DatabaseSync, entries = 300) {
  db.exec(
    `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a1','s','1000','c','asset',1),('a2','s','4000','r','revenue',1),('a3','t','1000','c','asset',1)`
  );
  const je = db.prepare(
    `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status, memo) VALUES (?, ?, ?, ?, 'order', ?, 'posted', ?)`
  );
  const jl = db.prepare(
    `INSERT INTO journal_lines (id, entry_id, account_id, debit, credit, ref_table, ref_id) VALUES (?, ?, ?, ?, ?, 'orders', ?)`
  );
  for (let i = 0; i < entries; i++) {
    je.run(`e${i}`, 's', `JE-${i}`, 1000 + i, `o${i}`, `memo ${i}`);
    jl.run(`l${i}a`, `e${i}`, 'a1', 100 + i, 0, `o${i}`);
    jl.run(`l${i}b`, `e${i}`, 'a2', 0, 100 + i, `o${i}`);
  }
  // a reversal pair (reversed_by_id is a self reference) and a bank transaction matched to an entry
  db.exec(`UPDATE journal_entries SET status = 'reversed', reversed_by_id = 'e1' WHERE id = 'e0'`);
  db.exec(
    `INSERT INTO bank_statements (id, store_id, gl_account_id, file_name) VALUES ('bs1','s','a1','f.csv')`
  );
  db.exec(
    `INSERT INTO bank_transactions (id, statement_id, store_id, date, description, amount_fils, direction, row_hash, matched_journal_entry_id, match_status) VALUES ('bt1','bs1','s',1,'d',10,'credit','rh','e2','auto_matched'),('bt2','bs1','s',1,'d2',10,'credit','rh2',NULL,'unmatched')`
  );
}

const snap = (db: DatabaseSync) => ({
  entries: db.prepare('SELECT * FROM journal_entries ORDER BY rowid').all(),
  lines: db.prepare('SELECT * FROM journal_lines ORDER BY rowid').all(),
  matches: db
    .prepare('SELECT id, matched_journal_entry_id FROM bank_transactions ORDER BY id')
    .all(),
});
const shape = (db: DatabaseSync, name: string) => ({
  cols: db.prepare(`PRAGMA table_info("${name}")`).all(),
  fks: db.prepare(`PRAGMA foreign_key_list("${name}")`).all(),
  idx: (
    db
      .prepare(
        `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`
      )
      .all(name) as { name: string; sql: string }[]
  ).map(r => `${r.name}: ${r.sql}`),
  ddl: (db.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(name) as { sql: string })
    .sql,
});
const addEntry = (db: DatabaseSync, source: string, id = `n-${source}`) =>
  db
    .prepare(
      `INSERT INTO journal_entries (id, store_id, entry_number, posted_at, source, source_id, status) VALUES (?, 's', ?, 1, ?, ?, 'posted')`
    )
    .run(id, `JE-${id}`, source, id);

describe('StoreDO 0007: journal_entries.source widened by a data-preserving rebuild (Ruling PAYOUT-SCHEMA-1)', () => {
  it('exists, after 0006', () => {
    expect(M0007).toBeTruthy();
    expect(files.indexOf(M0007)).toBe(
      files.findIndex(f => f.endsWith('0006_template_expand_only.sql')) + 1
    );
  });

  it('production before 0007 refuses the new sources (the defect this fixes)', () => {
    const db = beforeMigration();
    for (const s of NEW_SOURCES)
      expectThrows(() => addEntry(db, s), /journal_entries_source_chk|CHECK constraint/);
  });

  it('WHY a rebuild needs the copy-out: a bare DROP of journal_entries wipes every ledger line, even with FKs deferred', () => {
    const db = beforeMigration();
    seed(db, 5);
    db.exec('BEGIN');
    db.exec('PRAGMA defer_foreign_keys = ON');
    db.exec('DROP TABLE journal_entries');
    expect(db.prepare('SELECT COUNT(*) n FROM journal_lines').get()).toEqual({ n: 0 });
    expect(
      db.prepare(`SELECT matched_journal_entry_id m FROM bank_transactions WHERE id = 'bt1'`).get()
    ).toEqual({ m: null });
    db.exec('ROLLBACK');
  });

  it('a store with ledger rows keeps every entry, line, reversal link, bank match, rowid order and total; the new sources are accepted', () => {
    const db = beforeMigration();
    seed(db);
    const before = snap(db);
    const sums = db.prepare('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines').get();
    db.exec(fs.readFileSync(M0007, 'utf8'));
    expect(snap(db)).toEqual(before);
    expect(db.prepare('SELECT SUM(debit) d, SUM(credit) c FROM journal_lines').get()).toEqual(sums);
    expect((db.prepare('PRAGMA foreign_key_check').all() as unknown[]).length).toBe(0);
    expect(
      db.prepare(`SELECT reversed_by_id r FROM journal_entries WHERE id = 'e0'`).get()
    ).toEqual({ r: 'e1' });
    for (const s of NEW_SOURCES) addEntry(db, s);
    expectThrows(() => addEntry(db, 'bogus'), /journal_entries_source_chk|CHECK constraint/);
    // the leftovers of the copy-out are gone
    const left = db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%_0007'`).all();
    expect(left).toEqual([]);
  });

  it('the cascade still works after the rebuild (deleting an entry deletes its lines, FK intact)', () => {
    const db = beforeMigration();
    seed(db, 3);
    db.exec(fs.readFileSync(M0007, 'utf8'));
    db.exec(`DELETE FROM journal_entries WHERE id = 'e1'`);
    expect(db.prepare(`SELECT COUNT(*) n FROM journal_lines WHERE entry_id = 'e1'`).get()).toEqual({
      n: 0,
    });
    expect(db.prepare(`SELECT COUNT(*) n FROM journal_lines`).get()).toEqual({ n: 4 });
  });

  it('idempotent: running it again (a re-run of the list) loses nothing', () => {
    const db = beforeMigration();
    seed(db, 50);
    const before = snap(db);
    db.exec(fs.readFileSync(M0007, 'utf8'));
    db.exec(fs.readFileSync(M0007, 'utf8'));
    expect(snap(db)).toEqual(before);
  });

  it('the rebuilt table equals a fresh database: columns, foreign keys, indexes and CHECKs', () => {
    const rebuilt = beforeMigration();
    rebuilt.exec(fs.readFileSync(M0007, 'utf8'));
    const fresh = openDb('store');
    for (const t of ['journal_entries', 'journal_lines', 'bank_transactions']) {
      const a = shape(rebuilt, t);
      const b = shape(fresh, t);
      expect(a.cols, t).toEqual(b.cols);
      expect(a.fks, t).toEqual(b.fks);
      expect(a.idx, t).toEqual(b.idx);
    }
    expect(shape(rebuilt, 'journal_entries').ddl).toBe(shape(fresh, 'journal_entries').ddl);
  });

  it('a count mismatch aborts the whole migration (the guard), leaving the old table in place when run in a transaction', () => {
    const db = beforeMigration();
    seed(db, 10);
    const before = snap(db);
    // sabotage: a trigger that drops one restored line makes the post-copy counts differ
    db.exec(
      `CREATE TRIGGER sabotage AFTER INSERT ON journal_lines WHEN NEW.id = 'l3a' BEGIN DELETE FROM journal_lines WHERE id = 'l3a'; END`
    );
    db.exec('BEGIN');
    expectThrows(() => db.exec(fs.readFileSync(M0007, 'utf8')), /_guard_0007|CHECK constraint/);
    db.exec('ROLLBACK');
    db.exec('DROP TRIGGER sabotage');
    expect(snap(db)).toEqual(before);
  });

  it('is expand-only: the previous release writes only old sources, all still accepted', () => {
    const db = beforeMigration();
    db.exec(fs.readFileSync(M0007, 'utf8'));
    for (const s of [
      'order',
      'refund',
      'purchase_order',
      'expense',
      'stock_adjustment',
      'manual',
      'period_close',
      'opening_balance',
    ])
      addEntry(db, s);
  });
});
