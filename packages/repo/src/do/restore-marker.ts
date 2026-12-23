/**
 * The mark a paged backup restore leaves while it is unfinished (`_identity.restore_incomplete`), written with the first rows and
 * removed with the last. A store instance that finds it at the next restore knows its rows are a torn copy. `rows+auth` means
 * the backup also carried the credential tables. Also lowers the price flag a load raises, for a clean-up that could not finish.
 */
interface MarkerSql {
  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> };
}

/** undefined = no restore is unfinished. */
export function unfinishedRestore(sql: MarkerSql): { withAuth: boolean } | undefined {
  const row = sql.exec("SELECT v FROM _identity WHERE k = 'restore_incomplete'").toArray()[0];
  return row ? { withAuth: row.v === 'rows+auth' } : undefined;
}

export function markRestoreUnfinished(sql: MarkerSql, withAuth: boolean): void {
  sql.exec(
    `INSERT OR REPLACE INTO _identity (k, v) VALUES ('restore_incomplete', ?)`,
    withAuth ? 'rows+auth' : 'rows'
  );
}

export function clearUnfinishedRestore(sql: MarkerSql): void {
  sql.exec(`DELETE FROM _identity WHERE k = 'restore_incomplete'`);
}

export function lowerGoldReprice(sql: MarkerSql): void {
  sql.exec(`UPDATE do_flags SET value = 0 WHERE name = 'gold_reprice'`);
}
