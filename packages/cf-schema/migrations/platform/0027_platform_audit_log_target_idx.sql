-- Expand-only: one new index, no table change. The order and return timelines read the store-less rows of ONE resource from
-- `platform_audit_log` (target_type + target_id + created_at, apps/api/src/lib/audit-actors.ts `STORE_LESS_ROWS_SQL`). Until now
-- only (created_at) and (store_id, created_at) existed, so each request scanned every store-less row written since the order was
-- created. This makes it a point read. Re-run safe (IF NOT EXISTS); no rows are touched. To undo it, a later migration removes the
-- index by name.
-- Cost: one index entry per platform_audit_log row; building it reads the table once (see the PR for the size).
CREATE INDEX IF NOT EXISTS "platform_audit_log_target_created_at_idx"
  ON "platform_audit_log" ("target_type", "target_id", "created_at" DESC);
