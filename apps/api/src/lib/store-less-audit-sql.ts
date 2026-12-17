/**
 * The store-less audit rows of ONE resource, read from the platform D1 by the order and return timelines
 * (`withStoreLessRows` in audit-actors.ts). Its own module so the query-plan test runs the exact statement the app runs.
 * Params: ?1 target_type, ?2 target_id, ?3 limit, ?4 earliest created_at (ms). Served by `platform_audit_log_target_created_at_idx`
 * (migration 0027): a point read on (target_type, target_id), then a range on created_at.
 */
export const STORE_LESS_ROWS_SQL = `SELECT id, actor_id, action, meta, created_at FROM platform_audit_log
       WHERE created_at >= ?4 AND target_type = ?1 AND target_id = ?2 AND store_id IS NULL ORDER BY created_at DESC LIMIT ?3`;
