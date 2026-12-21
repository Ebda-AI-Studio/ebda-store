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
  // Settle-down (expand-only): one row per claim that reserved budget. A claim made before this table existed has no row and can never be settled.
  sql.exec(`CREATE TABLE IF NOT EXISTS premium_ai_budget_reservations (id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL, cost INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0)`);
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
    sql.exec('DELETE FROM premium_ai_budget_reservations');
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
    'INSERT INTO premium_ai_budget_reservations (id, store_id, cost) VALUES (?, ?, ?)',
    c.attemptId,
    c.storeId,
    c.cost
  );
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
  sql.exec('DELETE FROM premium_ai_budget_reservations');
}

export type PremiumSettleStatus =
  | 'refunded' // the reservation went down by `refund` (> 0)
  | 'exact' // usage equals the reservation: settled, nothing to give back
  | 'over' // usage exceeded the reservation: clamped, nothing given back (the caller alerts)
  | 'duplicate' // already settled: no-op
  | 'unknown' // no reservation row (claim predates settle, expired, or never debited): no-op
  | 'stale' // the claim's UTC day is not the shard's open day: no-op
  | 'invalid'; // actual not a positive safe integer, or the store does not match: no-op

/**
 * Settle one claim DOWN to the real provider usage (integer milli-neurons). Run in the shard's storage transaction.
 * Invariants: a claim settles at most once (first settle wins, even an `over` or `exact` one); the store and shard counters drop by the SAME
 * `reserved - actual`, never more than the reservation, never below 0; a claim of a day other than the shard's open, unclosed day is ignored.
 */
export function settlePremiumBudget(
  sql: PremiumBudgetSql,
  s: { storeId: string; attemptId: string; actual: number },
  day: number
): { status: PremiumSettleStatus; refund: number; reserved: number } {
  const none = (status: PremiumSettleStatus, reserved = 0) => ({ status, refund: 0, reserved });
  if (!Number.isSafeInteger(s.actual) || s.actual <= 0) return none('invalid');
  const row = sql
    .exec('SELECT day, closed, used FROM premium_ai_budget_day WHERE id=1')
    .toArray()[0];
  if (!row || Number(row.day) !== day || Number(row.closed) === 1) return none('stale');
  const res = sql
    .exec(
      'SELECT store_id, cost, settled FROM premium_ai_budget_reservations WHERE id=?',
      s.attemptId
    )
    .toArray()[0];
  if (!res) return none('unknown');
  const reserved = Number(res.cost);
  if (String(res.store_id) !== s.storeId) return none('invalid', reserved);
  if (Number(res.settled) === 1) return none('duplicate', reserved);

  sql.exec('UPDATE premium_ai_budget_reservations SET settled=1 WHERE id=?', s.attemptId);
  if (s.actual > reserved) return none('over', reserved);
  const refund = reserved - s.actual;
  if (refund === 0) return none('exact', reserved);

  const storeUsed = Number(
    sql.exec('SELECT used FROM premium_ai_budget_stores WHERE id=?', s.storeId).toArray()[0]
      ?.used ?? 0
  );
  sql.exec(
    'UPDATE premium_ai_budget_stores SET used=? WHERE id=?',
    Math.max(0, storeUsed - refund),
    s.storeId
  );
  sql.exec(
    'UPDATE premium_ai_budget_day SET used=? WHERE id=1',
    Math.max(0, Number(row.used) - refund)
  );
  return { status: 'refunded', refund, reserved };
}
