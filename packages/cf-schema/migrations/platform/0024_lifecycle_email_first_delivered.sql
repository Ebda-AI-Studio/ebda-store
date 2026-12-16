-- Hand-written (register row 3244, store#1489 review; Ahmad approved the rebuild: MIGRATION-0024-REBUILD-1216). The first-delivered
-- referral mail is a new lifecycle kind, `first_delivered`. Production's `store_lifecycle_emails` carries 0001's
-- `store_lifecycle_emails_kind_check`, which only allows the six kinds and `optout`, so recording the new kind would violate the
-- CHECK and the mail could never be sent. SQLite cannot ALTER a CHECK, so the table is rebuilt ONCE, and it is rebuilt WITHOUT
-- a CHECK on `kind`: the allowed kinds are validated in code (LIFECYCLE_EMAIL_KINDS in @ebda/shared, enforced by `record()` in
-- lifecycle-emails.service.ts and tests/unit/lifecycle-emails.test.ts), so a future kind never needs another rebuild. The
-- `status` CHECK stays.
-- DESTRUCTIVE by the expand-only rule (DROP TABLE, RENAME): ships under the `destructive-migration` label, with a D1 Time Travel
-- bookmark recorded right before the production deploy and tests/unit/lifecycle-emails-0024-lossless-copy.test.ts (every row and
-- column survives the copy).
-- Safe on D1: store_lifecycle_emails is a LEAF (nothing references it; its only FK points at stores). Re-run safe: the scratch
-- table is IF NOT EXISTS, rows are INSERT OR IGNORE, the drop is IF EXISTS, and a second run just rebuilds the same table.
CREATE TABLE IF NOT EXISTS "store_lifecycle_emails_new" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  CONSTRAINT "store_lifecycle_emails_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "store_lifecycle_emails_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "store_lifecycle_emails_status_check" CHECK ("status" IN ('sent', 'skipped', 'failed'))
);
INSERT OR IGNORE INTO "store_lifecycle_emails_new" ("id", "store_id", "kind", "status", "reason", "created_at")
  SELECT "id", "store_id", "kind", "status", "reason", "created_at" FROM "store_lifecycle_emails";
DROP TABLE IF EXISTS "store_lifecycle_emails";
ALTER TABLE "store_lifecycle_emails_new" RENAME TO "store_lifecycle_emails";
CREATE UNIQUE INDEX IF NOT EXISTS "store_lifecycle_emails_store_id_kind_key" ON "store_lifecycle_emails" ("store_id", "kind");
CREATE INDEX IF NOT EXISTS "store_lifecycle_emails_store_id_created_at_idx" ON "store_lifecycle_emails" ("store_id", "created_at");
-- A shop that already got the first-order referral ask must not get the new first-delivered one on its next delivery: one
-- `skipped` row each (the code guard in processLifecycleEmail covers the shops that delivered but never had that mail).
INSERT OR IGNORE INTO "store_lifecycle_emails" ("id", "store_id", "kind", "status", "reason")
  SELECT lower(hex(randomblob(16))), "store_id", 'first_delivered', 'skipped', 'before_first_delivered_mail'
    FROM "store_lifecycle_emails" WHERE "kind" = 'first_order' AND "status" = 'sent';
