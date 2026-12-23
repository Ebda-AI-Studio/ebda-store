-- APPEND-ONLY-1222 (Ahmad): gold_rates is the audit trail of every rate a shop priced with. A correction is a NEW row
-- (applyRates inserts one; a pending feed row is superseded by status 'rejected'), never an edit, so the table refuses:
--   - DELETE of a rate row;
--   - UPDATE of anything that changes what the rate IS (id, store, karat, rate, source, jump, feed reference, creator, created_at);
--   - UPDATE of status, decided_by or applied_at once the row is decided (status is no longer 'pending').
-- Still allowed, because the code does them: deciding a pending row (status, decided_by, applied_at) and setting
-- decided_by / created_by to NULL for actor erasure (OFFBOARD-1). gold_rates_current is a pointer, not history: untouched.
-- Expand-only: triggers add a guard, no column or row changes. Rollback: DROP TRIGGER gold_rates_append_only_update / _delete.
-- No bypass flag: the repricer raises do_flags.gold_reprice in normal work, so a flag would let normal code change history. The two
-- operator wipes (a failed backup restore, a cutover unseal) lift the delete guard inside their own transaction (wipeTables).
CREATE TRIGGER IF NOT EXISTS "gold_rates_append_only_delete" BEFORE DELETE ON "gold_rates"
BEGIN
  SELECT RAISE(ABORT, 'gold_rates: append-only, record a new rate instead of deleting one');
END;

CREATE TRIGGER IF NOT EXISTS "gold_rates_append_only_update" BEFORE UPDATE ON "gold_rates"
WHEN NEW."id" IS NOT OLD."id"
  OR NEW."store_id" IS NOT OLD."store_id"
  OR NEW."karat" IS NOT OLD."karat"
  OR NEW."rate_per_gram" IS NOT OLD."rate_per_gram"
  OR NEW."source" IS NOT OLD."source"
  OR NEW."jump_bps" IS NOT OLD."jump_bps"
  OR NEW."feed_reference" IS NOT OLD."feed_reference"
  OR NEW."created_at" IS NOT OLD."created_at"
  OR (NEW."created_by" IS NOT OLD."created_by" AND NEW."created_by" IS NOT NULL)
  OR (OLD."status" <> 'pending' AND (
    NEW."status" IS NOT OLD."status"
    OR NEW."applied_at" IS NOT OLD."applied_at"
    OR (NEW."decided_by" IS NOT OLD."decided_by" AND NEW."decided_by" IS NOT NULL)
  ))
BEGIN
  SELECT RAISE(ABORT, 'gold_rates: append-only, record a new rate instead of editing one');
END;
