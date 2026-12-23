// A bundle pins its products and variants (ON DELETE RESTRICT), so a catalogue delete must not take them away from it.
// Copied from tests/integration/bundle-fk-restrict.test.ts (row 1083), which stays, to the real store database.
//
// FINDING, by reading: the store database does not name the violated foreign key (prisma-lite maps it to P2003 with
// field_name 'unknown'), so lib/bundle-fk-errors.ts cannot recognise it. The delete is still refused and nothing is lost,
// but the merchant does not get the "used in a bundle" answer, and one pinned product fails a whole bulk delete. The three
// `it.fails` cases below hold the answer the merchant should get; turn them into `it` with the fix.
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));

import { VariantService } from '../src/services/variant.service';
import { BulkService } from '../src/services/bulk.service';
import { inStore, liveStore, setUpPlatform, sql } from './do-store-harness';

const S = '6b000000-0000-4000-8000-000000000001';

const addProduct = (id: string) =>
  sql(
    S,
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES (?, ?, ?, ?, 100000, 10, 'active')`,
    id,
    S,
    id,
    id
  );
const addVariant = (id: string, productId: string) =>
  sql(
    S,
    `INSERT INTO product_variants (id, product_id, title, inventory) VALUES (?, ?, ?, 10)`,
    id,
    productId,
    id
  );
async function addBundle(id: string, productId: string, variantId: string | null) {
  await sql(
    S,
    `INSERT INTO bundles (id, store_id, name, slug, pricing_type, pricing_value) VALUES (?, ?, ?, ?, 'fixed_price', 90000)`,
    id,
    S,
    id,
    id
  );
  await sql(
    S,
    `INSERT INTO bundle_items (id, bundle_id, product_id, variant_id, quantity) VALUES (?, ?, ?, ?, 1)`,
    `item-${id}`,
    id,
    productId,
    variantId
  );
}
const exists = async (table: 'products' | 'product_variants', id: string) =>
  (await sql(S, `SELECT id FROM ${table} WHERE id = ?`, id)).length === 1;

beforeAll(async () => {
  await setUpPlatform();
  await liveStore(S);

  await addProduct('pinned-v');
  await addVariant('v-pinned', 'pinned-v');
  await addBundle('b-variant', 'pinned-v', 'v-pinned');

  await addProduct('free-v');
  await addVariant('v-free', 'free-v');

  await addProduct('pinned-o');
  await sql(
    S,
    `INSERT INTO product_options (id, product_id, name) VALUES ('opt', 'pinned-o', 'Size')`
  );
  await addVariant('v-small', 'pinned-o');
  await addVariant('v-large', 'pinned-o');
  await addBundle('b-option', 'pinned-o', 'v-small');

  await addProduct('free-o');
  await sql(
    S,
    `INSERT INTO product_options (id, product_id, name) VALUES ('opt-free', 'free-o', 'Size')`
  );
  await addVariant('v-free-small', 'free-o');
  await addVariant('v-free-large', 'free-o');

  await addProduct('bulk-bundled');
  await addProduct('bulk-free');
  await addProduct('bulk-free-2');
  await addBundle('b-bulk', 'bulk-bundled', null);

  await addProduct('fast-a');
  await addProduct('fast-b');
});

describe('a bundle keeps what it pins', () => {
  it('a variant in a bundle is not deleted', async () => {
    await expect(
      inStore(S, () => VariantService.deleteVariant(S, 'pinned-v', 'v-pinned'))
    ).rejects.toThrow();
    expect(await exists('product_variants', 'v-pinned')).toBe(true);
  });

  it.fails('...and the merchant is told it is used in a bundle', async () => {
    await expect(
      inStore(S, () => VariantService.deleteVariant(S, 'pinned-v', 'v-pinned'))
    ).rejects.toMatchObject({ statusCode: 409, code: 'VARIANT_USED_IN_BUNDLE' });
  });

  it('a variant no bundle uses is deleted', async () => {
    await inStore(S, () => VariantService.deleteVariant(S, 'free-v', 'v-free'));
    expect(await exists('product_variants', 'v-free')).toBe(false);
  });

  it('an option with one pinned variant keeps every variant', async () => {
    await expect(
      inStore(S, () => VariantService.deleteOption(S, 'pinned-o', 'opt'))
    ).rejects.toThrow();
    expect(await exists('product_variants', 'v-small')).toBe(true);
    expect(await exists('product_variants', 'v-large')).toBe(true);
    expect(await sql(S, `SELECT id FROM product_options WHERE id = 'opt'`)).toHaveLength(1);
  });

  it.fails('...and the merchant is told it is used in a bundle', async () => {
    await expect(
      inStore(S, () => VariantService.deleteOption(S, 'pinned-o', 'opt'))
    ).rejects.toMatchObject({ statusCode: 409, code: 'VARIANT_USED_IN_BUNDLE' });
  });

  it('an option no bundle uses is deleted with its variants', async () => {
    await inStore(S, () => VariantService.deleteOption(S, 'free-o', 'opt-free'));
    expect(await sql(S, `SELECT id FROM product_options WHERE id = 'opt-free'`)).toHaveLength(0);
    expect(await exists('product_variants', 'v-free-small')).toBe(false);
    expect(await exists('product_variants', 'v-free-large')).toBe(false);
  });

  it('a permanent bulk delete never takes a bundled product away', async () => {
    await inStore(S, () => BulkService.bulkDelete(S, ['bulk-bundled', 'bulk-free'], true)).catch(
      () => undefined
    );
    expect(await exists('products', 'bulk-bundled')).toBe(true);
  });

  it.fails('...deletes the others and names the bundled one', async () => {
    const result = await inStore(S, () =>
      BulkService.bulkDelete(S, ['bulk-bundled', 'bulk-free-2'], true)
    );
    expect(result.failed).toBe(1);
    expect(result.errors[0]).toMatch(/used in a bundle/i);
    expect(await exists('products', 'bulk-free-2')).toBe(false);
  });

  it('a permanent bulk delete with nothing bundled deletes all of them', async () => {
    const result = await inStore(S, () => BulkService.bulkDelete(S, ['fast-a', 'fast-b'], true));
    expect(result).toEqual({ deleted: 2, failed: 0, errors: [] });
  });
});
