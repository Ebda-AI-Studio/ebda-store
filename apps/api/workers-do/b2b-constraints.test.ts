import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';

// M11 (register row 1083), moves part 1: the wholesale table rules of tests/integration/b2b-rls.test.ts, asserted on the store's
// own database. Ported cases: tier min_qty and price floor; one pending application per buyer; application status values; group,
// product and order-item ranges; deleting a group, variant or product. NOT ported (the old file stays until they are): the
// cross-store reference cases, plan entitlement, defaults, foreign-key catalogue, store delete and user delete.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const S = '0b2b0000-0000-4000-8000-000000000001';
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(S));

/** Runs one statement; answers '' when it is accepted, else the database's refusal. */
const run = (sql: string): Promise<string> =>
  runInDurableObject(stub(), (_i, st) => {
    try {
      st.storage.sql.exec(sql);
      return '';
    } catch (err) {
      return String(err);
    }
  });
const count = (table: string, where: string): Promise<number> =>
  runInDurableObject(stub(), (_i, st) =>
    Number(st.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).one().n)
  );
const ok = async (sql: string) => expect(await run(sql), sql).toBe('');
const refused = async (sql: string, why: RegExp) => expect(await run(sql), sql).toMatch(why);

const product = (id: string) =>
  ok(
    `INSERT INTO products (id, store_id, name, slug, price) VALUES ('${id}', '${S}', 'P', '${id}', 500)`
  );
const group = (id: string) =>
  ok(`INSERT INTO customer_groups (id, store_id, name) VALUES ('${id}', '${S}', '${id}')`);
const tier = (id: string, productId: string, minQty: number, price: number, extra = '') =>
  `INSERT INTO product_price_tiers (id, store_id, product_id, min_qty, price_minor, variant_id, group_id) VALUES ('${id}', '${S}', '${productId}', ${minQty}, ${price}, ${extra || 'NULL, NULL'})`;
const application = (id: string, user: string, status: string, groupId = 'NULL') =>
  `INSERT INTO wholesale_applications (id, store_id, user_id, business_name, phone, status, group_id) VALUES ('${id}', '${S}', '${user}', 'B', '1', '${status}', ${groupId})`;

describe('wholesale table rules on the store database', () => {
  it('refuses a tier below two units or below zero, and takes the boundary values', async () => {
    await product('p-min');
    await refused(tier('t-1', 'p-min', 1, 100), /product_price_tiers_min_qty_chk/);
    await refused(tier('t-2', 'p-min', 5, -1), /product_price_tiers_price_minor_chk/);
    await ok(tier('t-3', 'p-min', 2, 0));
    await refused(tier('t-4', 'p-min', 2, 100), /product_price_tiers_scope_min_qty_key/);
  });

  it('allows one pending application per buyer; a decided one does not block a new one', async () => {
    await ok(application('a-1', 'u-1', 'pending'));
    await refused(application('a-2', 'u-1', 'pending'), /UNIQUE constraint failed/);
    await ok(`UPDATE wholesale_applications SET status = 'rejected' WHERE id = 'a-1'`);
    await ok(application('a-3', 'u-1', 'pending'));
    await ok(application('a-4', 'u-1', 'approved'));
    await ok(application('a-5', 'u-1', 'revoked'));
    await refused(application('a-6', 'u-2', 'maybe'), /wholesale_applications_status_chk/);
  });

  it('range-checks group pricing, product minimum and audience, and the order line price source', async () => {
    await group('g-range');
    await product('p-range');
    const g = (set: string) => `UPDATE customer_groups SET ${set} WHERE id = 'g-range'`;
    await refused(g('discount_bps = 9001'), /customer_groups_discount_bps_chk/);
    await refused(g('discount_bps = -1'), /customer_groups_discount_bps_chk/);
    await refused(g(`pricing_mode = 'free'`), /customer_groups_pricing_mode_chk/);
    await ok(g(`pricing_mode = 'percent_off', discount_bps = 9000`));
    const p = (set: string) => `UPDATE products SET ${set} WHERE id = 'p-range'`;
    await refused(p('moq = 1'), /products_moq_chk/);
    await ok(p('moq = 2'));
    await refused(p(`audience = 'secret'`), /products_audience_chk/);
    const line = (id: string, source: string) =>
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, price_source) VALUES ('${id}', 'o-1', 'p-range', 'P', 1, 1, 1, '${source}')`;
    // the order row itself is not the subject here: the value check is reported before the missing order
    await refused(line('l-1', 'made-up'), /order_items_price_source_chk/);
  });

  it('deleting a group removes its tiers and keeps the application without the group', async () => {
    await group('g-del');
    await product('p-del');
    await ok(tier('t-g', 'p-del', 2, 100, `NULL, 'g-del'`));
    await ok(application('a-del', 'u-del', 'approved', `'g-del'`));
    await ok(`DELETE FROM customer_groups WHERE id = 'g-del'`);
    expect(await count('product_price_tiers', `id = 't-g'`)).toBe(0);
    expect(await count('wholesale_applications', `id = 'a-del' AND group_id IS NULL`)).toBe(1);
  });

  it('deleting a variant or a product removes its tiers', async () => {
    await product('p-gone');
    await ok(
      `INSERT INTO product_variants (id, product_id, title) VALUES ('v-gone', 'p-gone', 'V')`
    );
    await ok(tier('t-v', 'p-gone', 3, 100, `'v-gone', NULL`));
    await ok(tier('t-p', 'p-gone', 4, 100));
    await ok(`DELETE FROM product_variants WHERE id = 'v-gone'`);
    expect(await count('product_price_tiers', `id = 't-v'`)).toBe(0);
    expect(await count('product_price_tiers', `id = 't-p'`)).toBe(1);
    await ok(`DELETE FROM products WHERE id = 'p-gone'`);
    expect(await count('product_price_tiers', `id = 't-p'`)).toBe(0);
  });
});
