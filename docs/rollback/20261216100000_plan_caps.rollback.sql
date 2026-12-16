-- rollback.sql for 20261216100000_plan_caps (PLAN-CAPS-1216). Puts the two ceilings back to UNLIMITED (null) on the three public plans; nothing else changed.
-- Roll the CODE back first (the seeds, the pricing copy and the over-cap report read PLAN_CAPS). No store data was ever deleted or hidden by the caps.
UPDATE plans SET limits = limits || '{"maxProducts":null,"maxStorageMb":null}'::jsonb, updated_at = CURRENT_TIMESTAMP WHERE code IN ('basic', 'growth', 'business');

-- The platform D1 twin (packages/cf-schema/migrations/platform/0025_plan_caps.sql):
--   UPDATE "plans" SET "limits" = json_set("limits", '$.maxProducts', NULL, '$.maxStorageMb', NULL) WHERE "code" IN ('basic', 'growth', 'business');

-- After running this, delete the migration's row too:
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261216100000_plan_caps';
