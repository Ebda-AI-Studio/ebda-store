-- Hand-written (register row 3244, store#1489 review). The first-delivered referral mail is a new lifecycle kind, `first_delivered`.
-- Production's `store_lifecycle_emails` carries 0001's `store_lifecycle_emails_kind_check`, which only allows the six kinds and
-- `optout`, so recording the new kind would violate the CHECK and the mail could never be sent. SQLite cannot ALTER a CHECK, so the
-- table is rebuilt ONCE with the same CHECK plus the new kind (the same method as 0013_billing_reminders_grace_kinds).
-- DESTRUCTIVE by the expand-only rule (DROP TABLE, RENAME): ships under the `destructive-migration` label, with a D1 Time Travel
-- bookmark recorded right before the production deploy and tests/unit/lifecycle-emails-0024-lossless-copy.test.ts (every row and
-- column survives the copy, the new kind is accepted, the old kinds and statuses are still checked).
-- Safe on D1: store_lifecycle_emails is a LEAF (nothing references it; its only FK points at stores). Idempotent: the scratch table
-- is IF NOT EXISTS, rows are INSERT OR IGNORE.
CREATE TABLE IF NOT EXISTS "store_lifecycle_emails_new" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  CONSTRAINT "store_lifecycle_emails_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "store_lifecycle_emails_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "store_lifecycle_emails_kind_check" CHECK ("kind" IN ('add_products', 'payment_shipping', 'test_order', 'share_link', 'trial_recap', 'first_order', 'first_delivered', 'optout')),
  CONSTRAINT "store_lifecycle_emails_status_check" CHECK ("status" IN ('sent', 'skipped', 'failed'))
);
INSERT OR IGNORE INTO "store_lifecycle_emails_new" ("id", "store_id", "kind", "status", "reason", "created_at")
  SELECT "id", "store_id", "kind", "status", "reason", "created_at" FROM "store_lifecycle_emails";
DROP TABLE "store_lifecycle_emails";
ALTER TABLE "store_lifecycle_emails_new" RENAME TO "store_lifecycle_emails";
CREATE UNIQUE INDEX IF NOT EXISTS "store_lifecycle_emails_store_id_kind_key" ON "store_lifecycle_emails" ("store_id", "kind");
CREATE INDEX IF NOT EXISTS "store_lifecycle_emails_store_id_created_at_idx" ON "store_lifecycle_emails" ("store_id", "created_at");
