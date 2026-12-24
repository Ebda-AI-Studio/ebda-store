-- SUSPEND-TWO-HOLDS-1222: the platform's own hold on a store, kept apart from the billing pause, so paying never ends it.
-- Additive, nullable. NULL = no platform hold. The live copy is D1 (platform/0031 and 0032).
ALTER TABLE "stores"
  ADD COLUMN "platform_suspended_reason" TEXT,
  ADD COLUMN "platform_suspended_at" TIMESTAMP(3);

-- A store suspended before the two were kept apart is held by us when it has no billing reason, or when a record says one of us
-- suspended it after that pause began (same rule as D1 platform/0032). Otherwise it is paused for its bill only.
UPDATE "stores" s
   SET "platform_suspended_reason" = 'admin'
 WHERE s."status" = 'suspended' AND s."platform_suspended_reason" IS NULL
   AND (
     s."billing_suspended_reason" IS NULL
     OR EXISTS (
       SELECT 1 FROM "trust_requests" t
        WHERE t."store_id" = s."id" AND t."kind" = 'suspension'
          AND t."created_at" >= COALESCE(s."billing_suspended_at", 'epoch')
          AND NOT EXISTS (
            SELECT 1 FROM "audit_logs" r
             WHERE r."resource_id" = s."id" AND r."created_at" > t."created_at"
               AND (r."action" = 'store.reactivate'
                    OR (r."action" = 'store.status.updated' AND r."details"->>'newStatus' IN ('active', 'inactive'))
                    OR (r."action" = 'store.updated' AND r."details"->>'status' IN ('active', 'inactive'))))
     )
     OR EXISTS (
       SELECT 1 FROM "audit_logs" a
        WHERE a."resource_id" = s."id"
          AND (a."action" = 'store.suspend'
               OR (a."action" = 'store.status.updated' AND a."details"->>'newStatus' = 'suspended')
               OR (a."action" = 'store.updated' AND a."details"->>'status' = 'suspended'))
          AND a."created_at" >= COALESCE(s."billing_suspended_at", 'epoch')
          AND NOT EXISTS (
            SELECT 1 FROM "audit_logs" r
             WHERE r."resource_id" = s."id" AND r."created_at" > a."created_at"
               AND (r."action" = 'store.reactivate'
                    OR (r."action" = 'store.status.updated' AND r."details"->>'newStatus' IN ('active', 'inactive'))
                    OR (r."action" = 'store.updated' AND r."details"->>'status' IN ('active', 'inactive'))))
     )
   );
