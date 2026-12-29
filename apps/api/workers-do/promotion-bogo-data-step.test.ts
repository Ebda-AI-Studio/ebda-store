import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { MIGRATIONS, runMigrations } from '../src/cf/store-do/migrations';

const step = 'cf-0024_promotion_buy_one_get_one_free';
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };

describe('BOGO additive StoreDO data step', () => {
  it('defaults existing rows to ordinary promotions, keeps their data/checks and runs once', async () => {
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName('promotion-bogo-data-step'));
    await stub.schemaVersion();
    await runInDurableObject(stub, async (_instance, state) => {
      const sql = state.storage.sql;
      // Prepare exactly the pre-0024 fixture; production only executes the additive step below.
      sql.exec('ALTER TABLE promotions DROP COLUMN buy_one_get_one_free');
      sql.exec('DELETE FROM _migrations WHERE id = ?', step);
      for (const [id, type, value, cap] of [
        ['percent', 'percentage', 25, 1000],
        ['fixed', 'fixed', 500, null],
        ['shipping', 'free_shipping', 0, null],
      ]) {
        sql.exec(
          `INSERT INTO promotions (id, store_id, name, type, value, max_discount, scope_product_ids, scope_category_ids)
          VALUES (?, 'promotion-bogo-data-step', ?, ?, ?, ?, '[]', '[]')`,
          id,
          id,
          type,
          value,
          cap
        );
      }
      const before = sql.exec('SELECT * FROM promotions ORDER BY id').toArray();
      expect(before).toHaveLength(3);
      const ddl = MIGRATIONS.find(m => m.id === step)!.statements(new Set());
      expect(ddl).toHaveLength(1);
      expect(ddl[0]).toMatch(/^ALTER TABLE "promotions" ADD COLUMN "buy_one_get_one_free"/);
      expect(ddl[0]).not.toMatch(/\b(DROP|RENAME|DELETE|UPDATE|CREATE TABLE)\b/);
      expect(runMigrations(state.storage)).toEqual([step]);
      expect(sql.exec('SELECT * FROM promotions ORDER BY id').toArray()).toEqual(
        before.map(row => ({ ...row, buy_one_get_one_free: 0 }))
      );
      expect(runMigrations(state.storage)).toEqual([]);
      expect(() =>
        sql.exec("UPDATE promotions SET type = 'buy_one_get_one_free' WHERE id = 'fixed'")
      ).toThrow();
      expect(() =>
        sql.exec("UPDATE promotions SET buy_one_get_one_free = 2 WHERE id = 'fixed'")
      ).toThrow();
      sql.exec(
        "UPDATE promotions SET buy_one_get_one_free = 1, type = 'fixed', value = 0, max_discount = NULL WHERE id = 'fixed'"
      );
      expect(
        sql
          .exec(
            "SELECT buy_one_get_one_free, type, value, max_discount FROM promotions WHERE id = 'fixed'"
          )
          .one()
      ).toEqual({ buy_one_get_one_free: 1, type: 'fixed', value: 0, max_discount: null });
    });
  });
});
