-- READ-ONLY report for D1 `ebda-platform` (SUSPEND-TWO-HOLDS-1222). Three SELECTs, nothing is written. An operator runs it ONCE right
-- after the deploy that carries migrations 0031 + 0032:
--   npx wrangler d1 execute ebda-platform --remote --file scripts/ops/store-holds-report.sql
-- It prints store ids, addresses and states only: no owner, no customer, no amount.

-- 1. How many suspended stores there are, by what holds them.
SELECT COALESCE("platform_suspended_reason", '-') AS platform_hold,
       COALESCE("billing_suspended_reason", '-') AS billing_pause,
       COUNT(*) AS stores
  FROM "stores"
 WHERE "status" = 'suspended' AND "deleted_at" IS NULL
 GROUP BY 1, 2
 ORDER BY 3 DESC;

-- 2. Held by us AND with a bill: paying does not open these. Check each one is really our suspension; if not, press Reinstate.
SELECT "id", "slug", "billing_suspended_reason" AS billing_pause,
       datetime("billing_suspended_at" / 1000, 'unixepoch') AS paused_at_utc
  FROM "stores"
 WHERE "status" = 'suspended' AND "deleted_at" IS NULL
   AND "platform_suspended_reason" IS NOT NULL AND "billing_suspended_reason" IS NOT NULL
 ORDER BY "billing_suspended_at";

-- 3. Written after the migration, while the old release may still have been running, in a state worth a look: suspended with no
--    hold on record, or open although a hold was marked (it paid, or an admin reopened it, in those minutes). Any later change of
--    the row lists it too, so run this right after the deploy.
SELECT "id", "slug", "status",
       COALESCE("platform_suspended_reason", '-') AS platform_hold,
       COALESCE("billing_suspended_reason", '-') AS billing_pause,
       datetime("updated_at" / 1000, 'unixepoch') AS changed_at_utc
  FROM "stores"
 WHERE "deleted_at" IS NULL
   AND "updated_at" >= (SELECT unixepoch("applied_at") * 1000 FROM "d1_migrations"
                         WHERE "name" = '0032_store_platform_hold_backfill.sql')
   AND (("status" = 'suspended' AND "platform_suspended_reason" IS NULL
         AND ("billing_suspended_reason" IS NULL
              -- paused for a bill, then suspended by us while the old release was running: paying would open it
              OR EXISTS (SELECT 1 FROM "trust_requests" t
                          WHERE t."store_id" = "stores"."id" AND t."kind" = 'suspension'
                            AND t."created_at" >= (SELECT unixepoch("applied_at") * 1000 FROM "d1_migrations"
                                                    WHERE "name" = '0032_store_platform_hold_backfill.sql'))))
        OR ("status" <> 'suspended' AND "platform_suspended_reason" IS NOT NULL))
 ORDER BY "updated_at";
