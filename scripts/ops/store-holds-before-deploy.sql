-- READ-ONLY, run BEFORE migration 0032 and the deploy (PAY-REOPENS-NOW-1222). Two SELECTs, nothing is written:
--   npx wrangler d1 execute ebda-platform --remote --json --command="$(cat scripts/ops/store-holds-before-deploy.sql)"
-- (--command prints the rows; with --remote, --file prints a summary only.)
-- It prints store ids, addresses and states only: no owner, no customer, no amount.

-- 1. How many stores are suspended with a bill today.
SELECT COUNT(*) AS suspended_with_a_bill
  FROM "stores"
 WHERE "status" = 'suspended' AND "deleted_at" IS NULL AND "billing_suspended_reason" IS NOT NULL;

-- 2. Those 0032 will give NO hold: they will open by paying. The condition is 0032's own, negated. Check each one. If we did
--    suspend it, suspend it again from the admin after the deploy (with a reason).
SELECT "id", "slug", "billing_suspended_reason" AS billing_pause,
       datetime("billing_suspended_at" / 1000, 'unixepoch') AS paused_at_utc
  FROM "stores"
 WHERE "status" = 'suspended' AND "deleted_at" IS NULL AND "billing_suspended_reason" IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM "trust_requests" t
      WHERE t."store_id" = "stores"."id" AND t."kind" = 'suspension'
        AND t."created_at" >= COALESCE("stores"."billing_suspended_at", 0)
        AND NOT EXISTS (
          SELECT 1 FROM "platform_audit_log" r
           WHERE r."target_id" = "stores"."id" AND r."created_at" > t."created_at"
             AND (r."action" = 'store.reactivate'
                  OR (r."action" = 'store.status.updated' AND json_extract(r."meta", '$.details.newStatus') IN ('active', 'inactive'))
                  OR (r."action" = 'store.updated' AND json_extract(r."meta", '$.details.status') IN ('active', 'inactive')))))
   AND NOT EXISTS (
     SELECT 1 FROM "platform_audit_log" a
      WHERE a."target_id" = "stores"."id"
        AND (a."action" = 'store.suspend'
             OR (a."action" = 'store.status.updated' AND json_extract(a."meta", '$.details.newStatus') = 'suspended')
             OR (a."action" = 'store.updated' AND json_extract(a."meta", '$.details.status') = 'suspended'))
        AND a."created_at" >= COALESCE("stores"."billing_suspended_at", 0)
        AND NOT EXISTS (
          SELECT 1 FROM "platform_audit_log" r
           WHERE r."target_id" = "stores"."id" AND r."created_at" > a."created_at"
             AND (r."action" = 'store.reactivate'
                  OR (r."action" = 'store.status.updated' AND json_extract(r."meta", '$.details.newStatus') IN ('active', 'inactive'))
                  OR (r."action" = 'store.updated' AND json_extract(r."meta", '$.details.status') IN ('active', 'inactive')))))
 ORDER BY "billing_suspended_at";
