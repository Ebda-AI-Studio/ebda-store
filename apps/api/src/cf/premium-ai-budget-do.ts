import { DurableObject } from 'cloudflare:workers';
import { premiumShard, premiumShardCap, type PremiumClaim } from '../lib/ai/premium-budget';

const DAY_MS = 86_400_000;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

/** One independent shard partitions the platform allocation. Claiming a provider attempt is a one-way debit. */
export class PremiumAiBudget extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY CHECK(id=1),
      day INTEGER NOT NULL, platform_cap INTEGER NOT NULL, store_cap INTEGER NOT NULL, used INTEGER NOT NULL)`);
    sql.exec('CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, used INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY)');
  }

  async claim(c: PremiumClaim): Promise<boolean> {
    const day = Math.floor(Date.now() / DAY_MS);
    if (
      c.day !== day ||
      !c.storeId ||
      !c.attemptId ||
      !positive(c.cost) ||
      !positive(c.platformCap) ||
      !positive(c.storeCap) ||
      c.storeCap > c.platformCap ||
      c.shard !== premiumShard(c.storeId)
    )
      return false;
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const row = sql
        .exec('SELECT day, platform_cap, store_cap, used FROM budget WHERE id=1')
        .toArray()[0];
      if (row && Number(row.day) > day) return false;
      if (
        row &&
        Number(row.day) === day &&
        (Number(row.platform_cap) !== c.platformCap || Number(row.store_cap) !== c.storeCap)
      )
        return false;

      const sameDay = !!row && Number(row.day) === day;
      if (!sameDay) {
        sql.exec('DELETE FROM stores');
        sql.exec('DELETE FROM attempts');
        sql.exec(
          `INSERT OR REPLACE INTO budget (id, day, platform_cap, store_cap, used)
          VALUES (1, ?, ?, ?, 0)`,
          day,
          c.platformCap,
          c.storeCap
        );
      }
      if (sql.exec('SELECT id FROM attempts WHERE id=?', c.attemptId).toArray().length > 0)
        return false;

      const platformUsed = sameDay ? Number(row.used) : 0;
      const storeUsed = Number(
        sql.exec('SELECT used FROM stores WHERE id=?', c.storeId).toArray()[0]?.used ?? 0
      );
      if (
        c.cost > premiumShardCap(c.platformCap, c.shard) - platformUsed ||
        c.cost > c.storeCap - storeUsed
      )
        return false;

      sql.exec('INSERT INTO attempts (id) VALUES (?)', c.attemptId);
      sql.exec(
        `INSERT INTO stores (id, used) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET used=excluded.used`,
        c.storeId,
        storeUsed + c.cost
      );
      sql.exec('UPDATE budget SET used=? WHERE id=1', platformUsed + c.cost);
      return true;
    });
  }
}
