/**
 * List expiry dates and remove-by-value for the key store Durable Object (apps/api/src/cf/auth-state-core.ts). That object has a
 * database of its own with no shop tables; its list statements added after the raw SQL baseline live here, in the query layer.
 */

interface ListSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> };
}

export function createListExpiryTable(sql: ListSql): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS lst_exp (k TEXT PRIMARY KEY, exp INTEGER NOT NULL)`);
}

export function setListExpiry(sql: ListSql, k: string, exp: number): void {
  sql.exec(
    `INSERT INTO lst_exp (k, exp) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET exp = excluded.exp`,
    k,
    exp
  );
}

/** The list's date in epoch ms, or null when it has none. */
export function listExpiry(sql: ListSql, k: string): number | null {
  const d = sql.exec(`SELECT exp FROM lst_exp WHERE k = ?`, k).toArray()[0];
  return d ? (d.exp as number) : null;
}

export function clearListExpiry(sql: ListSql, k: string): void {
  sql.exec(`DELETE FROM lst_exp WHERE k = ?`, k);
}

/** Drops the list's date only when it has been reached. */
export function clearPassedListExpiry(sql: ListSql, k: string, now: number): void {
  sql.exec(`DELETE FROM lst_exp WHERE k = ? AND exp <= ?`, k, now);
}

export function removeListValues(sql: ListSql, k: string, v: string): void {
  sql.exec(`DELETE FROM lst WHERE k = ? AND v = ?`, k, v);
}

/** Removes the newest entry equal to `v`; false when there is none. */
export function removeNewestListValue(sql: ListSql, k: string, v: string): boolean {
  const r = sql
    .exec(`SELECT seq FROM lst WHERE k = ? AND v = ? ORDER BY seq DESC LIMIT 1`, k, v)
    .toArray()[0];
  if (!r) return false;
  sql.exec(`DELETE FROM lst WHERE seq = ?`, r.seq);
  return true;
}
