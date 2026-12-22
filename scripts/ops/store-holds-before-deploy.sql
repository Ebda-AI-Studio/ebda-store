-- READ-ONLY, run BEFORE migration 0032 and the deploy (PAY-REOPENS-NOW-1222). Four SELECTs, nothing is written. The deploy waits
-- until every store in lists 2 and 3 has a person's answer: the records cannot decide them (an audit write may have failed, a
-- reopening may never have been recorded).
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

-- 3. Those 0032 will mark `admin` although they carry a bill: paying will NOT open them. The complement of list 2. Check each
--    one: if the suspension on record was already lifted, press Reinstate after the deploy.
SELECT "id", "slug", "billing_suspended_reason" AS billing_pause,
       datetime("billing_suspended_at" / 1000, 'unixepoch') AS paused_at_utc
  FROM "stores"
 WHERE "status" = 'suspended' AND "deleted_at" IS NULL AND "billing_suspended_reason" IS NOT NULL
   AND "id" NOT IN (
     SELECT s."id" FROM "stores" s
      WHERE s."status" = 'suspended' AND s."deleted_at" IS NULL AND s."billing_suspended_reason" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM "trust_requests" t
           WHERE t."store_id" = s."id" AND t."kind" = 'suspension'
             AND t."created_at" >= COALESCE(s."billing_suspended_at", 0)
             AND NOT EXISTS (
               SELECT 1 FROM "platform_audit_log" r
                WHERE r."target_id" = s."id" AND r."created_at" > t."created_at"
                  AND (r."action" = 'store.reactivate'
                       OR (r."action" = 'store.status.updated' AND json_extract(r."meta", '$.details.newStatus') IN ('active', 'inactive'))
                       OR (r."action" = 'store.updated' AND json_extract(r."meta", '$.details.status') IN ('active', 'inactive')))))
        AND NOT EXISTS (
          SELECT 1 FROM "platform_audit_log" a
           WHERE a."target_id" = s."id"
             AND (a."action" = 'store.suspend'
                  OR (a."action" = 'store.status.updated' AND json_extract(a."meta", '$.details.newStatus') = 'suspended')
                  OR (a."action" = 'store.updated' AND json_extract(a."meta", '$.details.status') = 'suspended'))
             AND a."created_at" >= COALESCE(s."billing_suspended_at", 0)
             AND NOT EXISTS (
               SELECT 1 FROM "platform_audit_log" r
                WHERE r."target_id" = s."id" AND r."created_at" > a."created_at"
                  AND (r."action" = 'store.reactivate'
                       OR (r."action" = 'store.status.updated' AND json_extract(r."meta", '$.details.newStatus') IN ('active', 'inactive'))
                       OR (r."action" = 'store.updated' AND json_extract(r."meta", '$.details.status') IN ('active', 'inactive'))))))
 ORDER BY "billing_suspended_at";

-- 4. The evidence for lists 2 and 3: every suspension note and every suspend / reopen record of those stores, oldest first.
SELECT s."slug", 'suspension note' AS record, datetime(t."created_at" / 1000, 'unixepoch') AS at_utc
  FROM "stores" s JOIN "trust_requests" t ON t."store_id" = s."id" AND t."kind" = 'suspension'
 WHERE s."status" = 'suspended' AND s."deleted_at" IS NULL AND s."billing_suspended_reason" IS NOT NULL
UNION ALL
SELECT s."slug",
       a."action" || COALESCE(' -> ' || json_extract(a."meta", '$.details.newStatus'), ' -> ' || json_extract(a."meta", '$.details.status'), ''),
       datetime(a."created_at" / 1000, 'unixepoch')
  FROM "stores" s JOIN "platform_audit_log" a ON a."target_id" = s."id"
 WHERE s."status" = 'suspended' AND s."deleted_at" IS NULL AND s."billing_suspended_reason" IS NOT NULL
   AND a."action" IN ('store.suspend', 'store.reactivate', 'store.status.updated', 'store.updated')
 ORDER BY 1, 3;
