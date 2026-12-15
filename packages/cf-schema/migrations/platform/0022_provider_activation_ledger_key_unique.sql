-- Hand-written (the Postgres twin is migration 20261212090000_provider_activation_ledger_key_unique). The activation ledger row of an
-- ACTIVATION is keyed by its activation request id (`ref`): one row per activation, so a retry after a partial run appends it
-- exactly once. Only the two activation ops that carry a request id are constrained (the admin-enable row has no `ref`; the
-- deactivated / unblocked rows are events). Expand-only: an index. Idempotent, and 0001 carries the same index for a fresh database.
CREATE UNIQUE INDEX IF NOT EXISTS "provider_verification_events_activation_ref_key"
  ON "provider_verification_events" ("provider", "source_store_id", "ref")
  WHERE "op" IN ('activation.activated_self', 'activation.activated_admin') AND "ref" IS NOT NULL;
