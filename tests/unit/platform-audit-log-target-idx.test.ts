/**
 * The order and return timelines read the store-less audit rows of ONE resource from `platform_audit_log`. Without an index on
 * (target_type, target_id, created_at) that read scans every store-less row written since the order was created, on a public,
 * shopper-reachable route. This runs the EXACT statement the app runs (STORE_LESS_ROWS_SQL) against the real platform migrations
 * and fails if the plan is not a search on the target index.
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { STORE_LESS_ROWS_SQL } from '../../apps/api/src/lib/store-less-audit-sql';

const DIR = new URL('../../packages/cf-schema/migrations/platform/', import.meta.url);
const files = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith('.sql'))
  .sort();

function plan(db: DatabaseSync): string {
  const rows = db
    .prepare(`EXPLAIN QUERY PLAN ${STORE_LESS_ROWS_SQL}`)
    .all('order', 'o1', 50, 0) as Array<{ detail: string }>;
  return rows.map(r => r.detail).join(' | ');
}

describe('platform_audit_log target index (migration 0027)', () => {
  it('the timelines read a point on (target_type, target_id), not a scan of the created_at range', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    for (const f of files) db.exec(fs.readFileSync(new URL(f, DIR), 'utf8'));
    const p = plan(db);
    expect(p).toMatch(
      /SEARCH platform_audit_log USING INDEX platform_audit_log_target_created_at_idx/
    );
    expect(p).toMatch(/target_type=\? AND target_id=\?/);
  });

  it('the migration is expand-only: one CREATE INDEX IF NOT EXISTS, no table change, safe to run twice', () => {
    const f = files.find(x => x.startsWith('0027_platform_audit_log_target_idx'))!;
    const sql = fs.readFileSync(new URL(f, DIR), 'utf8').replace(/^--.*$/gm, '');
    expect(sql).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT|RENAME)\b/i);
    expect(sql.match(/CREATE INDEX IF NOT EXISTS/g)).toHaveLength(1);
    const db = new DatabaseSync(':memory:');
    for (const x of files) db.exec(fs.readFileSync(new URL(x, DIR), 'utf8'));
    expect(() => db.exec(fs.readFileSync(new URL(f, DIR), 'utf8'))).not.toThrow();
  });

  it('without the migration the plan is the created_at range (the test can fail)', () => {
    const db = new DatabaseSync(':memory:');
    for (const f of files.filter(x => !x.startsWith('0027_platform_audit_log_target_idx')))
      db.exec(fs.readFileSync(new URL(f, DIR), 'utf8'));
    expect(plan(db)).not.toMatch(/platform_audit_log_target_created_at_idx/);
  });
});
