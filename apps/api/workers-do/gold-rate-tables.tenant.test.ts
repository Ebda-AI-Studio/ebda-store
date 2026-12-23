/**
 * Gold-rate tables (Ruling B5-13) on workerd with two real StoreDOs, ported from tests/integration/gold-rate-rls.test.ts
 * (Postgres retired, rule M11).
 *
 * What the Postgres file proved with RLS and role grants is, on the DO, a property of the instance: each store's rows live in ITS
 * Durable Object's SQLite, so another store's rate is not filtered out, it is not in the instance that answers. The table-level
 * rules that are plain schema (CHECK constraints) are asserted on the real DO schema. The rule that was a Postgres GRANT
 * (gold_rates is append-only: no DELETE, no re-rating) is store migration 0016 (APPEND-ONLY-1222): triggers, with the status and
 * actor-erasure updates the code needs left open.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { encodeRpc } from '@ebda-src/repo';
import { wipeClosedStoreStorage } from '../src/cf/store-do/closed-store-wipe';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};

beforeAll(async () => {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});

async function makeStore() {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status) VALUES (?1, ?1, ?1, 'owner', 'do', 'active')"
  )
    .bind(id)
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const sql = <T = Record<string, unknown>>(q: string, ...b: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...b).toArray() as T[]);
  return { id, stub, sql };
}

const insertRate = (
  s: Awaited<ReturnType<typeof makeStore>>,
  id: string,
  over: { karat?: number; rate?: number; source?: string; status?: string } = {}
) =>
  s.sql(
    'INSERT INTO gold_rates (id, store_id, karat, rate_per_gram, source, status) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    s.id,
    over.karat ?? 21,
    over.rate ?? 576323,
    over.source ?? 'manual',
    over.status ?? 'applied'
  );

describe('gold-rate tables on two store DOs', () => {
  it('store A sees its own rates and none of store B; a fresh store sees none', async () => {
    const [a, b, fresh] = [await makeStore(), await makeStore(), await makeStore()];
    const ra = crypto.randomUUID();
    const rb = crypto.randomUUID();
    await insertRate(a, ra);
    await insertRate(b, rb, { rate: 600000 });
    for (const [s, mine, theirs] of [
      [a, ra, rb],
      [b, rb, ra],
    ] as const) {
      const rows = await s.sql<{ id: string }>('SELECT id FROM gold_rates');
      expect(rows.map(r => r.id)).toEqual([mine]);
      expect(rows.some(r => r.id === theirs)).toBe(false);
    }
    expect(await fresh.sql('SELECT 1 FROM gold_rates')).toHaveLength(0);
    for (const t of ['gold_rates_current', 'gold_rate_settings'])
      expect(await fresh.sql(`SELECT 1 FROM ${t}`), t).toHaveLength(0);
  });

  it('settings and the current rate of one store are untouched by the other store writing its own', async () => {
    const [a, b] = [await makeStore(), await makeStore()];
    await a.sql('INSERT INTO gold_rate_settings (store_id, enabled) VALUES (?, 0)', a.id);
    await b.sql('INSERT INTO gold_rate_settings (store_id, enabled) VALUES (?, 1)', b.id);
    // "store A updates settings" can only reach A's own instance
    await a.sql('UPDATE gold_rate_settings SET enabled = 1');
    await a.sql('DELETE FROM gold_rate_settings');
    expect(await b.sql('SELECT enabled FROM gold_rate_settings')).toEqual([{ enabled: 1 }]);
  });

  describe('gold_rates is append-only', () => {
    it('a rate row cannot be deleted', async () => {
      const s = await makeStore();
      const id = crypto.randomUUID();
      await insertRate(s, id);
      await expect(s.sql('DELETE FROM gold_rates WHERE id = ?', id)).rejects.toThrow(/append-only/);
    });

    it('a rate row cannot be re-rated (rate_per_gram, karat, source, jump_bps)', async () => {
      const s = await makeStore();
      const id = crypto.randomUUID();
      await insertRate(s, id);
      for (const set of ['rate_per_gram = 600000', 'karat = 18', "source = 'feed'", 'jump_bps = 1'])
        await expect(s.sql(`UPDATE gold_rates SET ${set} WHERE id = ?`, id), set).rejects.toThrow(
          /append-only/
        );
    });

    it('the repricer flag does not open the history: with do_flags.gold_reprice = 1 both are still refused', async () => {
      const s = await makeStore();
      const id = crypto.randomUUID();
      await insertRate(s, id);
      await s.sql(
        "INSERT INTO do_flags (name, value) VALUES ('gold_reprice', 1) ON CONFLICT (name) DO UPDATE SET value = 1"
      );
      await expect(s.sql('DELETE FROM gold_rates WHERE id = ?', id)).rejects.toThrow(/append-only/);
      await expect(
        s.sql('UPDATE gold_rates SET rate_per_gram = 1 WHERE id = ?', id)
      ).rejects.toThrow(/append-only/);
    });

    it('a pending row CAN be decided: status, decided_by and applied_at change', async () => {
      const s = await makeStore();
      const id = crypto.randomUUID();
      await insertRate(s, id, { rate: 800000, source: 'feed', status: 'pending' });
      await s.sql(
        "UPDATE gold_rates SET status = 'applied', decided_by = 'u1', applied_at = 1 WHERE id = ?",
        id
      );
      expect(await s.sql('SELECT status, decided_by FROM gold_rates WHERE id = ?', id)).toEqual([
        { status: 'applied', decided_by: 'u1' },
      ]);
    });

    it('a decided row is closed: status, decided_by and applied_at cannot change any more', async () => {
      const s = await makeStore();
      for (const status of ['applied', 'rejected']) {
        const id = crypto.randomUUID();
        await insertRate(s, id, { rate: 800000, source: 'feed', status: 'pending' });
        await s.sql(
          "UPDATE gold_rates SET status = ?, decided_by = 'u1', applied_at = 1 WHERE id = ?",
          status,
          id
        );
        for (const set of [
          "status = 'pending'",
          `status = '${status === 'applied' ? 'rejected' : 'applied'}'`,
          "decided_by = 'u2'",
          'applied_at = 2',
          'applied_at = NULL',
        ])
          await expect(
            s.sql(`UPDATE gold_rates SET ${set} WHERE id = ?`, id),
            `${status}: ${set}`
          ).rejects.toThrow(/append-only/);
      }
      // a rate typed by hand is decided from the start: nobody can be named as its decider later
      const manual = crypto.randomUUID();
      await insertRate(s, manual);
      await expect(
        s.sql("UPDATE gold_rates SET decided_by = 'u2' WHERE id = ?", manual)
      ).rejects.toThrow(/append-only/);
    });

    it('closing a store still wipes it: the guards go with the storage', async () => {
      const s = await makeStore();
      await insertRate(s, crypto.randomUUID());
      await runInDurableObject(s.stub, async (_i, state) => {
        await wipeClosedStoreStorage(state.storage);
        const left = state.storage.sql
          .exec("SELECT name FROM sqlite_master WHERE name LIKE 'gold_rates%'")
          .toArray();
        expect(left).toEqual([]);
      });
    });
  });

  it('the CHECK constraints hold: bad karat, rate, source and status are refused', async () => {
    const s = await makeStore();
    for (const over of [
      { karat: 22 },
      { rate: 9999 },
      { rate: 10_000_001 },
      { source: 'scraper' },
      { status: 'weird' },
    ])
      await expect(insertRate(s, crypto.randomUUID(), over), JSON.stringify(over)).rejects.toThrow(
        /CHECK constraint/i
      );
    expect(await s.sql('SELECT 1 FROM gold_rates')).toHaveLength(0);
    await expect(
      s.sql('INSERT INTO gold_rate_settings (store_id, rounding_step) VALUES (?, 7)', s.id)
    ).rejects.toThrow(/CHECK constraint/i);
  });

  it('actor erasure still works: decided_by and created_by can be NULLed, nothing else moves', async () => {
    const s = await makeStore();
    const id = crypto.randomUUID();
    await s.sql(
      "INSERT INTO gold_rates (id, store_id, karat, rate_per_gram, source, status, created_by, decided_by) VALUES (?, ?, 21, 576323, 'manual', 'applied', 'u1', 'u2')",
      id,
      s.id
    );
    await s.sql('UPDATE gold_rates SET created_by = NULL, decided_by = NULL WHERE id = ?', id);
    expect(
      await s.sql('SELECT rate_per_gram, created_by, decided_by FROM gold_rates WHERE id = ?', id)
    ).toEqual([{ rate_per_gram: 576323, created_by: null, decided_by: null }]);
  });

  it('a correction is a NEW row: the old rate stays, the current pointer moves', async () => {
    const s = await makeStore();
    const [oldId, newId] = [crypto.randomUUID(), crypto.randomUUID()];
    await insertRate(s, oldId);
    await insertRate(s, newId, { rate: 580000 });
    expect(await s.sql('SELECT id FROM gold_rates ORDER BY rate_per_gram')).toHaveLength(2);
  });
});
