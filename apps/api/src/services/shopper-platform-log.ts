/**
 * SHOPPER-LOGS-ERASE-1222, the platform half. A closed shopper account keeps WHAT they did (action, time, ids, order and money
 * facts) in `platform_audit_log`, never their address, browser or identifiers. A marker row is written first: audit-sink.ts
 * cleans, in the same INSERT, a row of a marked shopper that lands later. Then the rows already there are cleaned in bounded
 * batches. Both steps are safe to repeat. Rows of anyone else are never touched.
 */
import { cfBindings } from '../cf/bindings';
import { shopperPlatformMetaSql } from '../lib/audit-meta-redact';

/** The marker row's id is this plus the user id, so writing a row looks it up by primary key. */
export const SHOPPER_ERASED_ID = 'shopper-erased:';
// pq-allow(unused-export): test seam, imported by tests/unit/shopper-platform-log.test.ts
export const SHOPPER_LOG_BATCH = 200;
// pq-allow(unused-export): test seam, imported by tests/unit/shopper-platform-log.test.ts
export const SHOPPER_LOG_ROUNDS = 10;

/** The sign-in lines: written with nobody on them, their `details.email` holding the lockout key `<storeId>:<email>`. */
const SIGN_IN = `actor_id IS NULL AND action IN ('LOGIN_FAILED', 'LOGIN_SUCCESS')`;

/**
 * Call BEFORE the account is erased, while the address is still known: this shopper's sign-in lines get the user id as their
 * target, so the cleaning below (and its retries) finds them without the address. Removes nothing, so a closure that is then
 * refused has lost nothing. The lockout counters live elsewhere and are not touched.
 */
export async function markShopperSignInLines(userId: string, lockoutKey: string): Promise<void> {
  if (!(cfBindings() as { PLATFORM_DB?: unknown } | undefined)?.PLATFORM_DB) return;
  const { d1Run } = await import('./platform/billing-d1.js');
  await d1Run(
    `UPDATE platform_audit_log SET target_id = ?1 WHERE ${SIGN_IN} AND target_id IS NULL
       AND CASE WHEN json_valid(meta) THEN lower(json_extract(meta, '$.details.email')) = lower(?2) ELSE 0 END`,
    userId,
    lockoutKey
  );
}

/** Throws when rows are left after the last round, so the job that called is delivered again. No-op without the platform D1. */
export async function eraseShopperPlatformLog(userId: string): Promise<void> {
  if (!(cfBindings() as { PLATFORM_DB?: unknown } | undefined)?.PLATFORM_DB) return;
  const { d1Run } = await import('./platform/billing-d1.js');
  await d1Run(
    `INSERT OR IGNORE INTO platform_audit_log (id, actor_id, action, target_type, target_id, store_id, meta, created_at)
     VALUES ('${SHOPPER_ERASED_ID}' || ?1, NULL, 'audit.shopper_erased', 'user', ?1, NULL, '{}',
       CAST(unixepoch('subsec') * 1000 AS INTEGER))`,
    userId
  );
  const clean = shopperPlatformMetaSql('meta');
  for (let round = 0; round < SHOPPER_LOG_ROUNDS; round++) {
    const changed = await d1Run(
      `UPDATE platform_audit_log SET meta = ${clean} WHERE id IN (
         SELECT id FROM platform_audit_log
          WHERE (actor_id = ?1 OR (target_id = ?1 AND ${SIGN_IN})) AND json_valid(meta) AND json(meta) <> ${clean} LIMIT ${SHOPPER_LOG_BATCH})`,
      userId
    );
    if (changed < SHOPPER_LOG_BATCH) return;
  }
  throw new Error('shopper platform log: rows left after the last round');
}
