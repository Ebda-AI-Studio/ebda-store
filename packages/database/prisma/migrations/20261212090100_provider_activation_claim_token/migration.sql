-- Ruling PROVIDERS-ACTIVATION-3 (#786): the confirm token (its jti) that CLAIMED an activation request, so a retry carrying the SAME
-- token finishes a half-done claim at once and any other claimant is refused. Nullable and unused by older code: expand-only.
-- Rollback: ALTER TABLE "provider_activation_requests" DROP COLUMN "claim_token";
ALTER TABLE "provider_activation_requests" ADD COLUMN IF NOT EXISTS "claim_token" TEXT;
