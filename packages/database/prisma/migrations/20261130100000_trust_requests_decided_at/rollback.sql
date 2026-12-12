-- rollback.sql for 20261130100000_trust_requests_decided_at. Roll the CODE back first (it writes decidedAt).
ALTER TABLE "trust_requests" DROP COLUMN IF EXISTS "decided_at";

-- After running this, delete the migration's row too:
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261130100000_trust_requests_decided_at';
