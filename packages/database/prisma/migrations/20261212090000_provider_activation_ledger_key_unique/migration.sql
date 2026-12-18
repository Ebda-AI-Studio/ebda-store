-- SELF-SERVICE gap A7 (#786): the activation ledger row of an ACTIVATION is keyed by its activation request id (`ref`), one row
-- per activation, so a retry after a partial run appends it exactly once (the writer treats the unique violation as "already
-- recorded"). Only the two activation ops that carry a request id are constrained: the admin-enable row has no `ref`, the
-- deactivated / unblocked rows are events (many per request), and real-use evidence rows are untouched. Expand-only: an index.
-- Production was checked first (read-only, 2026-12-02): no existing (provider, source_store_id, ref) group has two such rows.
-- Rollback: DROP INDEX provider_verification_events_activation_ref_key;
CREATE UNIQUE INDEX IF NOT EXISTS "provider_verification_events_activation_ref_key"
  ON "provider_verification_events" ("provider", "source_store_id", "ref")
  WHERE "op" IN ('activation.activated_self', 'activation.activated_admin') AND "ref" IS NOT NULL;
