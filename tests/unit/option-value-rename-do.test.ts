/**
 * Renaming a size on the StoreDO schema: the variant stays (same id, stock and barcode) and takes the new name. A title somebody
 * typed by hand stays theirs. Same wiring as option-value-swatch-do.test.ts.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { openSqlite, META } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';

const raw = openSqlite();
const lite = createPrismaLite(META, nodeSqlRunner(raw), 'store-do', { unscoped: true }) as any;
const STORE = 'rename-store';

vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeWriter: async () => lite,
  storeDb: async () => lite,
  storeMoney: async () => ({}),
  storeStock: async () => ({}),
}));
vi.mock('../../apps/api/src/lib/public-cache', () => ({
  invalidateStoreProductCaches: async () => undefined,
}));
vi.mock('../../apps/api/src/lib/wa/catalog-state', () => ({ notifyCatalogChanged: () => {} }));
vi.mock('../../apps/api/src/services/r2-cleanup.service', () => ({
  deleteR2ObjectIfOrphan: async () => undefined,
}));

import { VariantService } from '../../apps/api/src/services/variant.service';

const variant = (id: string) =>
  raw
    .prepare('SELECT title, title_ar, inventory, barcode FROM product_variants WHERE id = ?')
    .get(id);

beforeAll(() => {
  raw.exec(
    `INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('p1', '${STORE}', 'tee', 'tee', 10000, 'draft');
     INSERT INTO product_options (id, product_id, name) VALUES ('o1', 'p1', 'Size');
     INSERT INTO product_option_values (id, option_id, value, value_ar) VALUES ('vs', 'o1', 'S', 'ص'), ('vm', 'o1', 'M', NULL);
     INSERT INTO product_variants (id, product_id, title, title_ar, inventory, barcode) VALUES
       ('a', 'p1', 'S', 'ص', 7, '111'), ('b', 'p1', 'Medium (hand typed)', NULL, 3, NULL);
     INSERT INTO product_variant_options (variant_id, value_id) VALUES ('a', 'vs'), ('b', 'vm');`
  );
});

describe('renaming an option value', () => {
  it('retitles its variant and keeps the stock and barcode', async () => {
    await VariantService.updateOptionValue(STORE, 'p1', 'vs', { value: 'Small', valueAr: 'صغير' });
    expect(variant('a')).toEqual({
      title: 'Small',
      title_ar: 'صغير',
      inventory: 7,
      barcode: '111',
    });
  });

  it('leaves a title typed by hand', async () => {
    await VariantService.updateOptionValue(STORE, 'p1', 'vm', { value: 'Med' });
    expect(variant('b')).toMatchObject({ title: 'Medium (hand typed)', inventory: 3 });
  });

  it('a rename whose variant write fails changes nothing, so saving again still retitles', async () => {
    raw.exec(
      "CREATE TRIGGER no_retitle BEFORE UPDATE ON product_variants BEGIN SELECT RAISE(ABORT, 'no'); END"
    );
    await expect(
      VariantService.updateOptionValue(STORE, 'p1', 'vs', { value: 'XS' })
    ).rejects.toThrow();
    raw.exec('DROP TRIGGER no_retitle');
    expect(raw.prepare("SELECT value FROM product_option_values WHERE id = 'vs'").get()).toEqual({
      value: 'Small',
    });
  });
});
