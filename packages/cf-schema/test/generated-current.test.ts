// The committed SQL and manifest are exactly what the generator produces from schema.prisma now
// (a new Prisma column or model without a regenerate fails here), and every raw Postgres invariant
// (named CHECKs, partial indexes) is either placed or consciously skipped with a reason.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  build,
  emitLateColumnsSql,
  emitSql,
  emitStoreMigrationsTs,
  MAX_COLUMNS,
} from '../scripts/generate.mjs';
import { migrationFiles, PKG } from './helpers';

const { out, manifest } = build();
const read = (rel: string) => fs.readFileSync(path.join(PKG, rel), 'utf8');

describe('generated schema is current', () => {
  it('store migration', () => {
    expect(read('migrations/store/0001_init.sql')).toBe(
      emitSql(out['store-do'], 'StoreDO schema (one SQLite Durable Object per store)')
    );
  });
  // A store runs a migration only if the generator lists it, and the id list below is typed by hand: a merge that
  // drops one file from both stays green while no store ever applies it. The folder is the list to compare with.
  it('every store migration file is listed, in number order', async () => {
    const { STORE_MIGRATIONS } = await import('../src/store/migrations.generated');
    const listed = STORE_MIGRATIONS.map(m => m.id);
    const files = migrationFiles('store').map(f => `cf-${path.basename(f, '.sql')}`);
    const unlisted = (ids: string[]) => files.filter(id => !ids.includes(id));
    // The check can fail: a list that lost its last entry is caught.
    expect(unlisted(listed.slice(0, -1))).toEqual([files.at(-1)]);
    expect(unlisted(listed)).toEqual([]);
    expect(listed).toEqual(files);
  });
  it('every listed store migration is its file word for word, and no number is used twice', async () => {
    const { STORE_MIGRATIONS } = await import('../src/store/migrations.generated');
    for (const m of STORE_MIGRATIONS)
      expect(m.sql, m.id).toBe(read(`migrations/store/${m.id.slice('cf-'.length)}.sql`));
    const numbers = migrationFiles('store').map(f => path.basename(f).slice(0, 4));
    const repeated = (all: string[]) => all.filter((n, i) => all.indexOf(n) !== i);
    // The check can fail: a number taken by two files is reported.
    expect(repeated([...numbers, numbers[0]])).toEqual([numbers[0]]);
    expect(repeated(numbers)).toEqual([]);
  });
  it('store migrations module carries both SQL files verbatim, in order', async () => {
    const { STORE_MIGRATIONS } = await import('../src/store/migrations.generated');
    expect(STORE_MIGRATIONS.map(m => m.id)).toEqual([
      'cf-0001_init',
      'cf-0002_invariants',
      'cf-0003_analytics',
      'cf-0004_template_current',
      'cf-0005_reorder_rules_one_per_item',
      'cf-0006_template_expand_only',
      'cf-0007_journal_sources',
      'cf-0009_ai_replace_backups',
      'cf-0010_shopify_import',
      'cf-0011_shopify_import_limits',
      'cf-0012_shopify_import_currency_gate',
      'cf-0013_order_delivery_unset',
      'cf-0014_auto_book_existing_off',
      'cf-0015_newsletter_welcome_email_status',
      'cf-0016_gold_rates_append_only',
      'cf-0017_books_outbox',
      'cf-0018_books_outbox_triggers',
      'cf-0019_ai_write_marks',
      'cf-0020_order_events_refund_index',
      'cf-0021_hot_path_indexes',
      'cf-0022_backorder_fills',
      'cf-0023_gateway_payouts',
      'cf-0024_promotion_buy_one_get_one_free',
      'cf-0025_promotion_bogo_pairing_and_free_units',
      'cf-0026_promotion_redemption_caps',
    ]);
    const sqlOf = (id: string) => STORE_MIGRATIONS.find(m => m.id === id)?.sql;
    expect(sqlOf('cf-0024_promotion_buy_one_get_one_free')).toBe(
      read('migrations/store/0024_promotion_buy_one_get_one_free.sql')
    );
    expect(read('migrations/store/0024_promotion_buy_one_get_one_free.sql')).toBe(
      emitLateColumnsSql(out['store-do'], 24, 'StoreDO: columns added after 0001 (migration 24)')
    );
    expect(sqlOf('cf-0017_books_outbox')).toBe(read('migrations/store/0017_books_outbox.sql'));
    expect(sqlOf('cf-0018_books_outbox_triggers')).toBe(
      read('migrations/store/0018_books_outbox_triggers.sql')
    );
    expect(sqlOf('cf-0020_order_events_refund_index')).toBe(
      read('migrations/store/0020_order_events_refund_index.sql')
    );
    expect(sqlOf('cf-0021_hot_path_indexes')).toBe(
      read('migrations/store/0021_hot_path_indexes.sql')
    );
    // row 629: only the two new tables, every statement safe to repeat (expand-only)
    const payouts = read('migrations/store/0023_gateway_payouts.sql');
    expect(sqlOf('cf-0023_gateway_payouts')).toBe(payouts);
    expect(
      [...payouts.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map(m => m[1]).sort()
    ).toEqual(['gateway_payout_lines', 'gateway_payouts']);
    expect(payouts).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE\s+")/);
    expect(typeof emitStoreMigrationsTs).toBe('function');
    expect(sqlOf('cf-0001_init')).toBe(read('migrations/store/0001_init.sql'));
    expect(sqlOf('cf-0002_invariants')).toBe(read('migrations/store/0002_invariants.sql'));
    expect(sqlOf('cf-0004_template_current')).toBe(
      read('migrations/store/0004_template_current.sql')
    );
    expect(sqlOf('cf-0005_reorder_rules_one_per_item')).toBe(
      read('migrations/store/0005_reorder_rules_one_per_item.sql')
    );
    expect(sqlOf('cf-0007_journal_sources')).toBe(
      read('migrations/store/0007_journal_sources.sql')
    );
    expect(sqlOf('cf-0011_shopify_import_limits')).toBe(
      read('migrations/store/0011_shopify_import_limits.sql')
    );
    expect(sqlOf('cf-0012_shopify_import_currency_gate')).toBe(
      read('migrations/store/0012_shopify_import_currency_gate.sql')
    );
    expect(sqlOf('cf-0013_order_delivery_unset')).toBe(
      read('migrations/store/0013_order_delivery_unset.sql')
    );
    expect(read('migrations/store/0013_order_delivery_unset.sql')).toBe(
      emitLateColumnsSql(out['store-do'], 13, 'StoreDO: columns added after 0001 (migration 13)')
    );
    expect(sqlOf('cf-0014_auto_book_existing_off')).toBe(
      read('migrations/store/0014_auto_book_existing_off.sql')
    );
    expect(sqlOf('cf-0015_newsletter_welcome_email_status')).toBe(
      read('migrations/store/0015_newsletter_welcome_email_status.sql')
    );
    expect(sqlOf('cf-0016_gold_rates_append_only')).toBe(
      read('migrations/store/0016_gold_rates_append_only.sql')
    );
    expect(read('migrations/store/0015_newsletter_welcome_email_status.sql')).toBe(
      emitLateColumnsSql(out['store-do'], 15, 'StoreDO: columns added after 0001 (migration 15)')
    );
    // by id, not by position: a number landing in between (0017/0018 are the books outbox) moves every index after it
    expect(STORE_MIGRATIONS.find(m => m.id === 'cf-0019_ai_write_marks')?.sql).toBe(
      read('migrations/store/0019_ai_write_marks.sql')
    );
    expect(read('migrations/store/0019_ai_write_marks.sql')).toBe(
      emitLateColumnsSql(out['store-do'], 19, 'StoreDO: columns added after 0001 (migration 19)')
    );
    expect(typeof emitStoreMigrationsTs).toBe('function');
  });
  it('platform migration', () => {
    expect(read('migrations/platform/0001_init.sql')).toBe(
      emitSql(out.d1, 'D1 ebda-platform schema (identity excluded: it lives in ebda-identity)')
    );
  });
  it('manifest', () => {
    expect(JSON.parse(read('generated/manifest.json'))).toEqual(
      JSON.parse(JSON.stringify({ ...manifest, meta: undefined }))
    );
    expect(JSON.parse(read('generated/prisma-meta.json'))).toEqual(
      JSON.parse(JSON.stringify(manifest.meta))
    );
  });
  it('no table passes the Durable Object column limit', () => {
    for (const db of Object.values(out) as { tables: { name: string; columns: unknown[] }[] }[])
      for (const t of db.tables) expect(t.columns.length, t.name).toBeLessThanOrEqual(MAX_COLUMNS);
  });
});

describe('raw Postgres invariants', () => {
  const inv = manifest.rawInvariants as {
    kind: string;
    name: string;
    table: string;
    disposition: string;
  }[];
  it('none is silently lost: every one is placed in a database or skipped with a stated reason', () => {
    expect(inv.length).toBeGreaterThan(100);
    for (const r of inv)
      expect(r.disposition, `${r.kind} ${r.name}`).toMatch(
        /^(store-do:|d1:|store-do:.*,d1:|skipped: .+)/
      );
    expect(inv.filter(r => /UNPLACED/.test(r.disposition))).toEqual([]);
  });
  it('the skipped ones are exactly: identity/analytics models and Postgres trigram GIN indexes (replaced by FTS5)', () => {
    for (const r of inv.filter(x => x.disposition.startsWith('skipped'))) {
      expect(r.disposition, r.name).toMatch(/targets (identity|analytics)|trigram GIN/);
    }
  });
});
