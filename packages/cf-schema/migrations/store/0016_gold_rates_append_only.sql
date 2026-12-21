-- APPEND-ONLY-1222 (Ahmad): gold_rates is the audit trail of every rate a shop priced with. A correction is a NEW row
-- (applyRates inserts one; a pending feed row is superseded by status 'rejected'), never an edit, so the table refuses:
--   - DELETE of a rate row;
--   - UPDATE of anything that changes what the rate IS (id, store, karat, rate, source, jump, feed reference, creator, created_at).
-- Still allowed, because the code does them: UPDATE of status, decided_by, applied_at (deciding a pending row) and of
-- decided_by / created_by to NULL for actor erasure (OFFBOARD-1). gold_rates_current is a pointer, not history: untouched.
-- Expand-only: triggers add a guard, no column or row changes. Rollback: DROP TRIGGER gold_rates_append_only_update / _delete.
-- Bypass: do_flags.gold_reprice = 1 (the flag a backup restore raises, so its compensating wipe can still empty the table).
CREATE TRIGGER IF NOT EXISTS "gold_rates_append_only_delete" BEFORE DELETE ON "gold_rates"
WHEN COALESCE((SELECT "value" FROM "do_flags" WHERE "name" = 'gold_reprice'), 0) <> 1
BEGIN
  SELECT RAISE(ABORT, 'gold_rates: append-only, record a new rate instead of deleting one');
END;

CREATE TRIGGER IF NOT EXISTS "gold_rates_append_only_update" BEFORE UPDATE ON "gold_rates"
WHEN COALESCE((SELECT "value" FROM "do_flags" WHERE "name" = 'gold_reprice'), 0) <> 1
  AND (NEW."id" IS NOT OLD."id"
    OR NEW."store_id" IS NOT OLD."store_id"
    OR NEW."karat" IS NOT OLD."karat"
    OR NEW."rate_per_gram" IS NOT OLD."rate_per_gram"
    OR NEW."source" IS NOT OLD."source"
    OR NEW."jump_bps" IS NOT OLD."jump_bps"
    OR NEW."feed_reference" IS NOT OLD."feed_reference"
    OR NEW."created_at" IS NOT OLD."created_at"
    OR (NEW."created_by" IS NOT OLD."created_by" AND NEW."created_by" IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT, 'gold_rates: append-only, record a new rate instead of editing one');
END;
