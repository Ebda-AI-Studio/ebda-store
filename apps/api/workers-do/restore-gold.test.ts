// P2-3 (2026-11-12 data-jobs audit): StoreDO.restoreFrom must restore a gold-rate store. The ebda_gold_price_guard_* triggers abort a
// gold-rate product / variant insert unless do_flags.gold_reprice = 1, which rolled back the whole restore before loadBackup raised it.
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { backupKey, type BackupManifest } from '../src/cf/store-do/backup';

const e = env as unknown as {
  STORE_DO: DurableObjectNamespace<StoreDO>;
  STORE_BACKUPS: R2Bucket;
};
const stub = (n: string) => e.STORE_DO.get(e.STORE_DO.idFromName(n));
const day = () => new Date().toISOString().slice(0, 10);

const GOLD_RATE = `INSERT INTO gold_rates (id, store_id, karat, rate_per_gram, source, status) VALUES ('gr1', 's', 21, 576323, 'manual', 'applied')`;
const OUTCOME = `INSERT INTO commerce_outcomes (id, store_id, kind, order_id, occurred_at) VALUES ('co1', 's', 'delivered', 'o1', 1)`;
const FISCAL = `INSERT INTO fiscal_documents (id, store_id, doc_type, serial, number, net_amount, total_amount, payload, retain_until) VALUES ('fd1', 's', 'receipt', 1, 'R-1', 100, 100, '{}', 32503680000000)`;

/** A store with history rows and enough products for a paged backup (products come after every history table). */
async function pagedBackup(S: string, history: string[]): Promise<BackupManifest> {
  await runInDurableObject(stub(S), (_i, s) => {
    for (const h of history) s.storage.sql.exec(h);
    for (let i = 0; i < 60; i++)
      s.storage.sql.exec(
        `INSERT INTO products (id, store_id, name, slug, price, status) VALUES (?, ?, 'P', ?, 100, 'active')`,
        `p${String(i).padStart(3, '0')}`,
        S,
        `p-${i}`
      );
  });
  return (await runInDurableObject(stub(S), (d: StoreDO) =>
    d.backupNow(S, { snapshotRows: 10, partRows: 20 })
  )) as BackupManifest;
}
const stateOf = (n: string) =>
  runInDurableObject(stub(n), (_i, s) => {
    const n1 = (q: string) => s.storage.sql.exec(q).toArray()[0].n;
    return {
      products: n1('SELECT count(*) AS n FROM products'),
      rates: n1('SELECT count(*) AS n FROM gold_rates'),
      outcomes: n1('SELECT count(*) AS n FROM commerce_outcomes'),
      fiscal: n1('SELECT count(*) AS n FROM fiscal_documents'),
      raised: n1(`SELECT count(*) AS n FROM do_flags WHERE name = 'gold_reprice' AND value = 1`),
      torn: n1(`SELECT count(*) AS n FROM _identity WHERE k = 'restore_incomplete'`),
      fk: s.storage.sql.exec('PRAGMA foreign_keys').toArray()[0].foreign_keys,
    };
  });
const EMPTY = { products: 0, rates: 0, outcomes: 0, fiscal: 0, raised: 0, torn: 0, fk: 1 };
const HISTORY = [GOLD_RATE, OUTCOME, FISCAL];
/** Every row of the tables the wipe empties, by value: a count alone would miss a row that was replaced. */
const rowsOf = (n: string) =>
  runInDurableObject(stub(n), (_i, s) =>
    JSON.stringify(
      ['products', 'gold_rates', 'commerce_outcomes', 'fiscal_documents'].map(t =>
        s.storage.sql.exec(`SELECT * FROM ${t} ORDER BY id`).toArray()
      )
    )
  );
/** A second shop, not part of the restore, with rows in the same tables. */
const secondShop = async (n: string) => {
  await runInDurableObject(stub(n), (_i, s) => {
    for (const h of HISTORY) s.storage.sql.exec(h);
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('p000', ?, 'Other', 'p-0', 900, 'active')`,
      n
    );
  });
  expect(await stateOf(n)).toEqual({ ...EMPTY, products: 1, rates: 1, outcomes: 1, fiscal: 1 });
};

describe('a failed paged restore is all or nothing, history tables included (APPEND-ONLY-1222)', () => {
  it.each([
    ['gold', [GOLD_RATE]],
    ['all-history', HISTORY],
  ])(
    '%s: a corrupt part empties the target, reports the real error, and the same target restores later',
    async (name, history) => {
      const [S, T, OTHER] = [`rf-${name}-src`, `rf-${name}-dst`, `rf-${name}-other`];
      const m = await pagedBackup(S, history);
      await secondShop(OTHER);
      const before = [await rowsOf(S), await rowsOf(OTHER)];
      const key = backupKey(S, m.takenAt.slice(0, 10), m.tables.products.parts![2].file);
      const good = await (await e.STORE_BACKUPS.get(key))!.text();
      await e.STORE_BACKUPS.put(key, '["id"]\n');

      const bad = await stub(T).restoreFrom(S, day());
      expect(bad).toMatchObject({
        ok: false,
        code: 'products: file checksum differs from manifest',
      });
      expect(await stateOf(T)).toEqual(EMPTY);
      expect([await rowsOf(S), await rowsOf(OTHER)]).toEqual(before); // the wipe reached the target only

      await e.STORE_BACKUPS.put(key, good);
      const res = await stub(T).restoreFrom(S, day());
      expect(res.ok, JSON.stringify(res).slice(0, 300)).toBe(true);
      if (res.ok) expect(Object.entries(res.data).filter(([, t]) => !t.ok)).toEqual([]);
      expect(await stateOf(T)).toEqual({
        ...EMPTY,
        products: 60,
        rates: 1,
        outcomes: history.includes(OUTCOME) ? 1 : 0,
        fiscal: history.includes(FISCAL) ? 1 : 0,
      });
      // the guards are back after the wipe
      await expect(
        runInDurableObject(stub(T), (_i, s) => s.storage.sql.exec('DELETE FROM gold_rates'))
      ).rejects.toThrow(/append-only/);
      await expect(
        runInDurableObject(stub(T), (_i, s) =>
          s.storage.sql.exec('UPDATE gold_rates SET rate_per_gram = 1')
        )
      ).rejects.toThrow(/append-only/);
      if (history.includes(FISCAL))
        for (const t of ['commerce_outcomes', 'fiscal_documents'])
          await expect(
            runInDurableObject(stub(T), (_i, s) => s.storage.sql.exec(`DELETE FROM ${t}`)),
            t
          ).rejects.toThrow(/append-only|retained/);
    }
  );

  it('a restore whose instance died mid-load is wiped and run again; a store with rows and no marker is still refused', async () => {
    const [S, T, LIVE, OTHER] = ['rf-torn-src', 'rf-torn-dst', 'rf-live-dst', 'rf-torn-other'];
    await pagedBackup(S, [GOLD_RATE]);
    await secondShop(OTHER);
    const before = [await rowsOf(S), await rowsOf(OTHER)];
    const leftover = (n: string, marked: boolean) =>
      runInDurableObject(stub(n), (_i, s) => {
        s.storage.sql.exec(GOLD_RATE.replace("'gr1'", "'left-behind'"));
        s.storage.sql.exec(`INSERT INTO do_flags (name, value) VALUES ('gold_reprice', 1)`);
        // ON DELETE RESTRICT, and the parent table is emptied first: passes only while the wipe defers the foreign keys
        s.storage.sql.exec(
          `INSERT INTO accounts (id, store_id, code, name_en, type) VALUES ('a1', 's', '1000', 'Bank', 'asset')`
        );
        s.storage.sql.exec(
          `INSERT INTO bank_statements (id, store_id, gl_account_id, file_name) VALUES ('b1', 's', 'a1', 'f.csv')`
        );
        if (marked)
          s.storage.sql.exec(`INSERT INTO _identity (k, v) VALUES ('restore_incomplete', 'rows')`);
      });
    await leftover(T, true);
    // closed: a closed store keeps its rows for the retention period, so the clean-up is refused too and the marker stays
    const closed = (value: number) =>
      runInDurableObject(stub(T), (_i, s) => {
        s.storage.sql.exec(
          `INSERT INTO do_flags (name, value) VALUES ('closed', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
          value
        );
      });
    await closed(1);
    const kept = await rowsOf(T);
    expect(await stub(T).restoreFrom(S, day())).toMatchObject({
      ok: false,
      code: 'STORE_CLOSED',
      status: 410,
    });
    expect(await rowsOf(T)).toBe(kept);
    expect(await stateOf(T)).toMatchObject({ rates: 1, torn: 1 });

    await closed(0);
    const res = await stub(T).restoreFrom(S, day());
    expect(res.ok, JSON.stringify(res).slice(0, 300)).toBe(true);
    expect(await stateOf(T)).toEqual({ ...EMPTY, products: 60, rates: 1 });
    expect([await rowsOf(S), await rowsOf(OTHER)]).toEqual(before);

    await leftover(LIVE, false);
    expect(await stub(LIVE).restoreFrom(S, day())).toMatchObject({
      ok: false,
      code: 'restore target must be empty',
    });
    expect((await stateOf(LIVE)).rates).toBe(1);
  });
});

describe('restoreFrom with gold-rate products', () => {
  it('restores a gold product and its variants, row-for-row, and leaves gold_reprice cleared', async () => {
    const S = 'rg-src';
    const src = stub(S);
    await runInDurableObject(src, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO do_flags (name, value) VALUES ('gold_reprice', 1) ON CONFLICT (name) DO UPDATE SET value = 1`
      );
      s.storage.sql.exec(
        `INSERT INTO products (id, store_id, name, slug, price, status, pricing_mode, gold_karat, gold_weight_mg, making_charge_type, making_charge_value, gold_margin_bps)
         VALUES ('gp1', ?, 'Ring', 'ring', 1000, 'active', 'gold_rate', 21, 3250, 'per_gram', 15000, 0)`,
        S
      );
      s.storage.sql.exec(
        `INSERT INTO product_variants (id, product_id, title, sku, price, pricing_mode) VALUES ('gv1', 'gp1', 'V', 'R-1', 1200, 'gold_rate')`
      );
      s.storage.sql.exec(`UPDATE do_flags SET value = 0 WHERE name = 'gold_reprice'`);
    });
    await runInDurableObject(src, (d: StoreDO) => d.backupNow(S));

    const T = 'rg-target';
    const res = await stub(T).restoreFrom(S, day());
    expect(JSON.stringify(res)).toContain('"ok":true');
    if (res.ok) for (const t of Object.values(res.data)) expect(t.ok).toBe(true);
    const got = await runInDurableObject(stub(T), (_i, s) => ({
      p: s.storage.sql.exec(`SELECT id, price FROM products WHERE id = 'gp1'`).toArray(),
      v: s.storage.sql.exec(`SELECT id, price FROM product_variants WHERE id = 'gv1'`).toArray(),
      f: s.storage.sql.exec(`SELECT value FROM do_flags WHERE name = 'gold_reprice'`).toArray(),
    }));
    expect(got.p).toEqual([{ id: 'gp1', price: 1000 }]);
    expect(got.v).toEqual([{ id: 'gv1', price: 1200 }]);
    expect(got.f.every(r => r.value === 0)).toBe(true);
  });

  it('a non-gold store restores with every table ok and no gold_reprice row left behind', async () => {
    const S = 'rg-plain-src';
    const src = stub(S);
    await runInDurableObject(src, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO products (id, store_id, name, slug, price, status) VALUES ('pp1', ?, 'Mug', 'mug', 500, 'active')`,
        S
      );
    });
    await runInDurableObject(src, (d: StoreDO) => d.backupNow(S));
    const T = 'rg-plain-target';
    const res = await stub(T).restoreFrom(S, day());
    expect(res.ok).toBe(true);
    if (res.ok) for (const [t, v] of Object.entries(res.data)) expect([t, v.ok]).toEqual([t, true]);
    const f = await runInDurableObject(stub(T), (_i, s) =>
      s.storage.sql.exec(`SELECT value FROM do_flags WHERE name = 'gold_reprice'`).toArray()
    );
    expect(f).toEqual([]);
  });
});
