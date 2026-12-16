-- Hand-written (PLAN-CAPS-1216, Ahmad): product and storage ceilings on every PAID plan, for all stores, existing and new.
-- The platform D1 `plans` rows hold `limits` as JSON text; json_set changes only these two keys and keeps every other one. Expand-only data update:
-- nothing is deleted, no store is reassigned; a store already over a cap keeps its data and cannot add more (assertWithinLimit).
-- Hidden rows (free / pro / comped / founding_free) are not touched. The numbers live in PLAN_CAPS (packages/shared/src/schemas/plan-limits.ts);
-- tests/unit/plan-caps.test.ts pins this file to it. Idempotent: running it again sets the same values.
-- No Postgres twin on purpose: Postgres is removed (Neon-zero), the platform D1 is where `plans` is read; the seeds are the fallback for a missing row.
-- Rollback (puts both ceilings back to unlimited; roll the CODE back first, nothing was ever deleted or hidden):
--   UPDATE "plans" SET "limits" = json_set("limits", '$.maxProducts', NULL, '$.maxStorageMb', NULL) WHERE "code" IN ('basic', 'growth', 'business');

-- PLAN-CAP:basic
UPDATE "plans" SET "limits" = json_set("limits", '$.maxProducts', 500, '$.maxStorageMb', 2048), "updated_at" = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE "code" = 'basic' AND json_valid("limits");
-- PLAN-CAP:growth
UPDATE "plans" SET "limits" = json_set("limits", '$.maxProducts', 5000, '$.maxStorageMb', 20480), "updated_at" = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE "code" = 'growth' AND json_valid("limits");
-- PLAN-CAP:business
UPDATE "plans" SET "limits" = json_set("limits", '$.maxProducts', 50000, '$.maxStorageMb', 102400), "updated_at" = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE "code" = 'business' AND json_valid("limits");
