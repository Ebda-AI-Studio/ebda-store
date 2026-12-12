-- Hand-written (Shopify cloner review). The two start limits are enforced INSIDE the store's database, in the same step as the
-- insert, because a check-then-insert in the Worker races under parallel starts:
--   1. one ACTIVE import per store: a partial unique index over (store_id) for the two active states, so the second insert is
--      refused (UNIQUE constraint failed -> the service answers 429 SHOPIFY_IMPORT_BUSY);
--   2. at most 3 imports per rolling 24 hours: a BEFORE INSERT trigger counts the store's recent jobs and aborts the insert with
--      'SHOPIFY_IMPORT_DAILY_LIMIT' (the service answers 429). Only jobs created AT OR BEFORE the new one count (a window
--      of the 24 hours BEFORE it): a backup restore replays rows in primary-key order, so an OLD job can be inserted after
--      newer ones, and counting the newer ones would abort the whole restore of a store with four or more jobs. The StoreDO is single threaded and the trigger runs inside the
--      insert, so two parallel starts cannot both pass.
-- Expand-only and idempotent; the StoreDO records it in `_migrations` as cf-0011_shopify_import_limits and applies it once.
CREATE UNIQUE INDEX IF NOT EXISTS "shopify_import_jobs_one_active"
  ON "shopify_import_jobs" ("store_id") WHERE "status" IN ('queued', 'importing');

CREATE TRIGGER IF NOT EXISTS "shopify_import_jobs_daily_limit" BEFORE INSERT ON "shopify_import_jobs"
WHEN (SELECT COUNT(*) FROM "shopify_import_jobs"
       WHERE "store_id" = NEW."store_id" AND "created_at" > NEW."created_at" - 86400000
         AND "created_at" <= NEW."created_at") >= 3
BEGIN
  SELECT RAISE(ABORT, 'SHOPIFY_IMPORT_DAILY_LIMIT');
END;
