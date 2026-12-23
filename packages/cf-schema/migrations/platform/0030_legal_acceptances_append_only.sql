-- APPEND-ONLY-1222 (Ahmad): legal_acceptances is consent EVIDENCE (Ruling NZ-N27B). On Postgres the ebda_app role had no
-- UPDATE/DELETE grant; D1 has no roles, so the same rule is a pair of triggers:
--   - UPDATE may only change what the erasure and retention jobs rewrite: ip and user_agent, and user_id once, from the
--     person's id to the pseudonym erasure writes (`erased:<uuid>`, 43 characters; D1 caps a GLOB pattern at 50 bytes,
--     so the shape is checked in parts). doc_key, version, accepted_at, source and id never change.
--   - DELETE only once the row is older than the 7-year retention (deleteAfterYears in erasure-classification.json; the
--     trigger uses 7 x 365 days, which a calendar 7 years always exceeds, so the retention job is never blocked).
-- Expand-only: guards, no column or row changes. Rollback: DROP TRIGGER legal_acceptances_append_only_update / _delete.
CREATE TRIGGER IF NOT EXISTS "legal_acceptances_append_only_update" BEFORE UPDATE ON "legal_acceptances"
WHEN NEW."id" IS NOT OLD."id"
  OR NEW."doc_key" IS NOT OLD."doc_key"
  OR NEW."version" IS NOT OLD."version"
  OR NEW."accepted_at" IS NOT OLD."accepted_at"
  OR NEW."source" IS NOT OLD."source"
  OR (NEW."user_id" IS NOT OLD."user_id" AND NOT (
    substr(OLD."user_id", 1, 7) <> 'erased:'
    AND substr(NEW."user_id", 1, 7) = 'erased:'
    AND length(NEW."user_id") = 43
    AND substr(NEW."user_id", 8) NOT GLOB '*[^0-9a-f-]*'
    AND length(replace(substr(NEW."user_id", 8), '-', '')) = 32
    AND substr(NEW."user_id", 16, 1) || substr(NEW."user_id", 21, 1)
      || substr(NEW."user_id", 26, 1) || substr(NEW."user_id", 31, 1) = '----'
  ))
BEGIN
  SELECT RAISE(ABORT, 'legal_acceptances: append-only consent evidence');
END;

CREATE TRIGGER IF NOT EXISTS "legal_acceptances_append_only_delete" BEFORE DELETE ON "legal_acceptances"
WHEN OLD."accepted_at" > CAST(unixepoch('subsec') * 1000 AS INTEGER) - 220752000000
BEGIN
  SELECT RAISE(ABORT, 'legal_acceptances: consent evidence is kept for 7 years');
END;
