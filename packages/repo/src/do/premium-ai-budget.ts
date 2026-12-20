/** Storage local to one premium-budget Durable Object shard. Never the platform directory. */
interface PremiumBudgetSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export function ensurePremiumBudgetStorage(sql: PremiumBudgetSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS premium_ai_budget_day (id INTEGER PRIMARY KEY CHECK(id=1),
    day INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0, platform_cap INTEGER NOT NULL, store_cap INTEGER NOT NULL, used INTEGER NOT NULL)`);
  sql.exec(
    'CREATE TABLE IF NOT EXISTS premium_ai_budget_stores (id TEXT PRIMARY KEY, used INTEGER NOT NULL)'
  );
  sql.exec('CREATE TABLE IF NOT EXISTS premium_ai_budget_attempts (id TEXT PRIMARY KEY)');
}

/** Called inside the shard's storage transaction. The caller validates the claim and derives its shard allocation. */
export function debitPremiumBudget(
  sql: PremiumBudgetSql,
  c: { storeId: string; attemptId: string; cost: number; platformCap: number; storeCap: number },
  day: number,
  shardCap: number
): boolean {
  const row = sql
    .exec('SELECT day, closed, platform_cap, store_cap, used FROM premium_ai_budget_day WHERE id=1')
    .toArray()[0];
  if (row && (Number(row.day) > day || (Number(row.day) === day && Number(row.closed) === 1)))
    return false;
  if (
    row &&
    Number(row.day) === day &&
    (Number(row.platform_cap) !== c.platformCap || Number(row.store_cap) !== c.storeCap)
  )
    return false;

  const sameDay = !!row && Number(row.day) === day;
  if (!sameDay) {
    sql.exec('DELETE FROM premium_ai_budget_stores');
    sql.exec('DELETE FROM premium_ai_budget_attempts');
    sql.exec(
      `INSERT OR REPLACE INTO premium_ai_budget_day (id, day, platform_cap, store_cap, used)
      VALUES (1, ?, ?, ?, 0)`,
      day,
      c.platformCap,
      c.storeCap
    );
  }
  if (
    sql.exec('SELECT id FROM premium_ai_budget_attempts WHERE id=?', c.attemptId).toArray().length >
    0
  )
    return false;

  const platformUsed = sameDay ? Number(row.used) : 0;
  const storeUsed = Number(
    sql.exec('SELECT used FROM premium_ai_budget_stores WHERE id=?', c.storeId).toArray()[0]
      ?.used ?? 0
  );
  if (c.cost > shardCap - platformUsed || c.cost > c.storeCap - storeUsed) return false;

  sql.exec('INSERT INTO premium_ai_budget_attempts (id) VALUES (?)', c.attemptId);
  sql.exec(
    `INSERT INTO premium_ai_budget_stores (id, used) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET used=excluded.used`,
    c.storeId,
    storeUsed + c.cost
  );
  sql.exec('UPDATE premium_ai_budget_day SET used=? WHERE id=1', platformUsed + c.cost);
  return true;
}

/** Run in the shard's storage transaction; never clear a current or future UTC day's debits. */
export function expirePremiumBudgetIdentifiers(sql: PremiumBudgetSql, currentDay: number): void {
  const row = sql.exec('SELECT day FROM premium_ai_budget_day WHERE id=1').toArray()[0];
  if (!row || Number(row.day) >= currentDay) return;
  // Keep a closed-day marker: clock rollback must not reopen cleared attempt IDs.
  sql.exec('UPDATE premium_ai_budget_day SET closed=1 WHERE id=1 AND closed=0');
  sql.exec('DELETE FROM premium_ai_budget_stores');
  sql.exec('DELETE FROM premium_ai_budget_attempts');
}
