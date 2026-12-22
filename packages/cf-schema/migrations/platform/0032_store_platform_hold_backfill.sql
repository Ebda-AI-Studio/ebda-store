-- Hand-written (SUSPEND-TWO-HOLDS-1222, PAY-REOPENS-NOW-1222). 0031 added the platform's own hold. A store suspended today gets
-- the hold `admin` when:
--   * it has no billing reason (only an admin suspends without one)
--   * or it has one AND a record says one of us suspended it after that pause began, with no reactivation recorded since: a
--     suspension note (trust_requests), or a platform audit row (one of the three admin routes).
-- Any other store with a billing reason is paused for its bill only: no hold, so paying opens it at once. A suspension we made
-- that left no record in this database cannot be seen here: scripts/ops/store-holds-before-deploy.sql lists those stores for a
-- check by hand BEFORE this file runs.
--
-- The release that is still running between this file and the deploy ignores both columns and behaves as before. The time is left
-- NULL: it is not known. Safe to run again BEFORE the deploy, never after it.
UPDATE "stores"
   SET "platform_suspended_reason" = 'admin'
 WHERE "status" = 'suspended' AND "platform_suspended_reason" IS NULL
   AND (
     "billing_suspended_reason" IS NULL
     OR EXISTS (
       SELECT 1 FROM "trust_requests" t
        WHERE t."store_id" = "stores"."id" AND t."kind" = 'suspension'
          AND t."created_at" >= COALESCE("stores"."billing_suspended_at", 0)
          AND NOT EXISTS (
            SELECT 1 FROM "platform_audit_log" r
             WHERE r."target_id" = "stores"."id" AND r."created_at" > t."created_at"
               AND (r."action" = 'store.reactivate'
                    OR (r."action" = 'store.status.updated' AND json_extract(r."meta", '$.details.newStatus') IN ('active', 'inactive'))
                    OR (r."action" = 'store.updated' AND json_extract(r."meta", '$.details.status') IN ('active', 'inactive'))))
     )
     OR EXISTS (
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
                    OR (r."action" = 'store.updated' AND json_extract(r."meta", '$.details.status') IN ('active', 'inactive'))))
     )
   );
