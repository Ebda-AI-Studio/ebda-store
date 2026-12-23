// Saved answers live 24 hours. The nightly purge removes the expired ones on rows that already exist; a valid one stays, so a
// repeated request still gets its first answer and does not run again.
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { nodeSyncSql } from './node-sync-sql';
import { ensureKeyedSchema, KEY_TTL_MS, purgeExpiredAnswers, runKeyed } from '../src/do/keyed-op';
import { ensureStockOpsSchema } from '../src/do/stock-ops';
import { ensureIdempotencySchema, runWrites } from '../src/rpc/writes';
import { createPrismaLite } from '../src/prisma-lite/client';
import { META, openSqlite } from './diff-harness';
import { nodeSqlRunner } from './node-sql';

const NOW = 1_800_000_000_000;
const TABLES = ['_money_ops', '_stock_ops', '_idempotency'] as const;

function world() {
  const raw = new DatabaseSync(':memory:');
  const db = nodeSyncSql(raw);
  ensureKeyedSchema(db, '_money_ops');
  ensureStockOpsSchema(db);
  ensureIdempotencySchema(db as unknown as Parameters<typeof ensureIdempotencySchema>[0]);
  const put = (table: (typeof TABLES)[number], k: string, at: number) =>
    table === '_idempotency'
      ? db.run('INSERT INTO _idempotency (k, fp, result, at) VALUES (?, ?, ?, ?)', [
          k,
          'f',
          '{}',
          at,
        ])
      : db.run(`INSERT INTO ${table} (k, op, fp, result, at) VALUES (?, 'op', 'f', '{}', ?)`, [
          k,
          at,
        ]);
  const keys = (table: string) => db.all(`SELECT k FROM ${table} ORDER BY k`, []).map(r => r.k);
  return { db, put, keys };
}

describe('nightly purge of saved answers', () => {
  it('removes the expired rows of all three tables and keeps every valid one', () => {
    const w = world();
    for (const t of TABLES) {
      w.put(t, 'expired-long', NOW - 40 * KEY_TTL_MS);
      w.put(t, 'expired-just', NOW - KEY_TTL_MS - 1);
      w.put(t, 'valid-last-ms', NOW - KEY_TTL_MS + 1);
      w.put(t, 'valid-new', NOW);
    }
    expect(purgeExpiredAnswers(w.db, NOW)).toBe(6);
    for (const t of TABLES) expect(w.keys(t)).toEqual(['valid-last-ms', 'valid-new']);
    expect(purgeExpiredAnswers(w.db, NOW)).toBe(0);
  });

  it('a repeat inside the 24 hours is answered from the saved row after the purge and runs once', () => {
    const w = world();
    let runs = 0;
    const pay = (now: number) =>
      runKeyed(
        w.db,
        '_money_ops',
        'pay',
        { amount: 5 },
        'pay-key-0001',
        () => now,
        () => ({
          run: ++runs,
        })
      );
    expect(pay(NOW)).toEqual({ run: 1 });
    const lastValid = NOW + KEY_TTL_MS - 1;
    purgeExpiredAnswers(w.db, lastValid);
    expect(pay(lastValid)).toEqual({ run: 1 });
    expect(runs).toBe(1);
  });

  it('never removes a row a repeat would still be answered from, at any age around the limit', () => {
    for (const age of [-1, 0, 1].map(d => KEY_TTL_MS + d)) {
      const answered = (purge: boolean) => {
        const w = world();
        runKeyed(
          w.db,
          '_money_ops',
          'pay',
          {},
          'pay-key-0002',
          () => NOW - age,
          () => 'first'
        );
        if (purge) purgeExpiredAnswers(w.db, NOW);
        return runKeyed(
          w.db,
          '_money_ops',
          'pay',
          {},
          'pay-key-0002',
          () => NOW,
          () => 'second'
        );
      };
      expect(answered(true)).toBe(answered(false));
    }
  });
});

describe('nightly purge and the write batch, which keeps its own limit', () => {
  it('never removes an answer a repeated batch would still get, around 24 h', async () => {
    const STORE = 'store-a';
    for (const age of [-1, 0, 1].map(d => KEY_TTL_MS + d)) {
      const repeat = async (purge: boolean) => {
        const raw = openSqlite();
        const sql = nodeSqlRunner(raw);
        const db = nodeSyncSql(raw);
        ensureKeyedSchema(db, '_money_ops');
        ensureStockOpsSchema(db);
        ensureIdempotencySchema(sql);
        const lite = createPrismaLite(META as never, sql, 'store-do', { storeId: STORE }) as never;
        let clock = NOW - age;
        const batch = {
          key: 'req-key-0001',
          ops: [
            {
              model: 'StorePage',
              op: 'create' as const,
              args: { data: { storeId: STORE, slug: 'a', title: 'a', isPublished: true } },
            },
          ],
        };
        await runWrites(lite, sql, batch, () => clock);
        clock = NOW;
        if (purge) purgeExpiredAnswers(db, NOW);
        // the first answer comes back, or the batch runs again and meets the page it made
        return (await runWrites(lite, sql, batch, () => clock)).ok;
      };
      expect(await repeat(true), `age ${age}`).toBe(await repeat(false));
    }
  });
});
