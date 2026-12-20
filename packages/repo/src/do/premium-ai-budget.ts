/** Storage local to one premium-budget Durable Object shard. Never the platform directory. */
interface PremiumBudgetSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export function ensurePremiumBudgetStorage(sql: PremiumBudgetSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY CHECK(id=1),
    day INTEGER NOT NULL, platform_cap INTEGER NOT NULL, store_cap INTEGER NOT NULL, used INTEGER NOT NULL)`);
  sql.exec('CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, used INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY)');
}

/** Called inside the shard's storage transaction. The caller validates the claim and derives its shard allocation. */
export function debitPremiumBudget(
  sql: PremiumBudgetSql,
  c: { storeId: string; attemptId: string; cost: number; platformCap: number; storeCap: number },
  day: number,
  shardCap: number
): boolean {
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
  if (c.cost > shardCap - platformUsed || c.cost > c.storeCap - storeUsed) return false;

  sql.exec('INSERT INTO attempts (id) VALUES (?)', c.attemptId);
  sql.exec(
    `INSERT INTO stores (id, used) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET used=excluded.used`,
    c.storeId,
    storeUsed + c.cost
  );
  sql.exec('UPDATE budget SET used=? WHERE id=1', platformUsed + c.cost);
  return true;
}
