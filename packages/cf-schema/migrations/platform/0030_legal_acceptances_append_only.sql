-- APPEND-ONLY-1222 (Ahmad): legal_acceptances is consent EVIDENCE (Ruling NZ-N27B). On Postgres the ebda_app role had no
-- UPDATE/DELETE grant; D1 has no roles, so the same rule is a pair of triggers:
--   - UPDATE may only change the personal columns the erasure and retention jobs rewrite: user_id (pseudonymised),
--     ip and user_agent (NULLed). doc_key, version, accepted_at, source and id never change.
--   - DELETE only once the row is older than the 7-year retention (deleteAfterYears in erasure-classification.json; the
--     trigger uses 7 x 365 days, which a calendar 7 years always exceeds, so the retention job is never blocked).
-- Expand-only: guards, no column or row changes. Rollback: DROP TRIGGER legal_acceptances_append_only_update / _delete.
CREATE TRIGGER IF NOT EXISTS "legal_acceptances_append_only_update" BEFORE UPDATE ON "legal_acceptances"
WHEN NEW."id" IS NOT OLD."id"
  OR NEW."doc_key" IS NOT OLD."doc_key"
  OR NEW."version" IS NOT OLD."version"
  OR NEW."accepted_at" IS NOT OLD."accepted_at"
  OR NEW."source" IS NOT OLD."source"
BEGIN
  SELECT RAISE(ABORT, 'legal_acceptances: append-only consent evidence');
END;

CREATE TRIGGER IF NOT EXISTS "legal_acceptances_append_only_delete" BEFORE DELETE ON "legal_acceptances"
WHEN OLD."accepted_at" > CAST(unixepoch('subsec') * 1000 AS INTEGER) - 220752000000
BEGIN
  SELECT RAISE(ABORT, 'legal_acceptances: consent evidence is kept for 7 years');
END;
