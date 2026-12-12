// The optional "only if untouched since the create" condition of importProductsBatch: off by default (the catalogue import is
// unchanged), and when set it is decided inside the same transaction.
import { expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { importProductsBatch, type ImportRowPlan } from '../src/do/catalog-import';

const variants = [{ sku: 'S', option1Name: 'Size', option1Value: 'M', inventory: 0 }];
const row = (over: Partial<ImportRowPlan>): ImportRowPlan => ({
  rowIndex: 0,
  existingId: 'p1',
  existingSlug: null,
  slug: '',
  fields: { status: 'draft' },
  imported: {},
  categoryIds: null,
  tagIds: null,
  imageUrls: null,
  variants,
  ...over,
});
const seed = () => {
  const raw = openSqlite();
  raw.exec(
    `INSERT INTO products (id, store_id, name, slug, price, status, updated_at) VALUES ('p1', 's1', 'Mine', 'mine', 100, 'active', 1000)`
  );
  raw.exec(`INSERT INTO tags (id, store_id, name) VALUES ('t1', 's1', 'merchant')`);
  raw.exec(`INSERT INTO product_tags (product_id, tag_id) VALUES ('p1', 't1')`);
  return { raw, db: nodeSyncSql(raw) };
};
const run = (db: ReturnType<typeof nodeSyncSql>, r: ImportRowPlan) =>
  importProductsBatch(db, { storeId: 's1', aiFields: [], userId: 'u1', rows: [r] });
const n = (raw: ReturnType<typeof openSqlite>, t: string) =>
  (raw.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;

it('without the condition the write replaces status, tags and variants exactly as before (the catalogue import)', () => {
  const { raw, db } = seed();
  run(db, row({ tagIds: [] }));
  expect((raw.prepare('SELECT status FROM products').get() as { status: string }).status).toBe(
    'draft'
  );
  expect(n(raw, 'product_tags')).toBe(0);
  expect(n(raw, 'product_variants')).toBe(1);
});

it('with the condition, a product that changed since the create is refused whole: nothing is written', () => {
  const { raw, db } = seed();
  expect(() => run(db, row({ onlyIfUntouchedAt: 1000, tagIds: [] }))).toThrow(/changed since/);
  expect((raw.prepare('SELECT status FROM products').get() as { status: string }).status).toBe(
    'active'
  );
  expect(n(raw, 'product_tags')).toBe(1);
  expect(n(raw, 'product_variants')).toBe(0);
});

it('with the condition, an untouched draft is written', () => {
  const { raw, db } = seed();
  raw.exec(`UPDATE products SET status = 'draft'`);
  raw.exec(`DELETE FROM product_tags`);
  run(db, row({ onlyIfUntouchedAt: 1000, tagIds: ['t1'] }));
  expect(n(raw, 'product_variants')).toBe(1);
  expect(n(raw, 'product_tags')).toBe(1);
});
