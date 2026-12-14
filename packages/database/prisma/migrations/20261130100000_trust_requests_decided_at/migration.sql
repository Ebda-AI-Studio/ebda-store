-- trust_requests.decided_at: when a request left `open` (resolved or rejected). Additive, nullable, expand-only.
-- NULL = still open, or decided before this column existed.
ALTER TABLE "trust_requests" ADD COLUMN "decided_at" TIMESTAMP(3);
