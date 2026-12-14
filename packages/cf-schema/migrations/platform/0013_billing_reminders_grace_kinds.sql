-- Hand-written (Ruling BILL-NOTICE-1, S2-13; Ruling BILLING-REMINDERS-REBUILD-1). Grace-period notice stages share billing_reminders
-- as one row per stage: `grace_start` (InstaPay payment went overdue), `grace_d1` (one day before the pause) and `suspended`.
-- Production's table still carries 0001's `billing_reminders_kind_check`, which only allows d7/d3/d1/d0/suspended, so claiming
-- `grace_start` inside the past_due transaction violated the CHECK and ROLLED THE TRANSITION BACK (no suspension). SQLite cannot
-- ALTER a CHECK, so the table is rebuilt ONCE, and it is rebuilt WITHOUT any CHECK on `kind`: the allowed kinds are validated in code
-- (BILLING_REMINDER_KINDS in @ebda/shared, enforced by assertBillingReminderKind and tests/unit/billing-reminder-kinds.test.ts), so a
-- future stage never needs another destructive rebuild.
-- DESTRUCTIVE by the expand-only rule (DROP TABLE, RENAME): shipped under the `destructive-migration` label per the ruling, with a
-- staging run (row counts before and after), a D1 Time Travel bookmark recorded right before the production deploy, and
-- tests/unit/billing-reminders-0013-lossless-copy.test.ts (every row, id, kind and column survives the copy).
-- Safe on D1: billing_reminders is a LEAF (nothing references it; its only FK points at stores), so the DROP's implicit DELETE
-- cascades to no child. Idempotent: the scratch table is IF NOT EXISTS, rows are INSERT OR IGNORE, and a re-run just rebuilds the
-- same table. On a database that never had the CHECK (a fresh one) it is a plain copy.
CREATE TABLE IF NOT EXISTS "billing_reminders_new" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "subscription_id" TEXT NOT NULL,
  "due_at" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  CONSTRAINT "billing_reminders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_reminders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT OR IGNORE INTO "billing_reminders_new" ("id", "store_id", "subscription_id", "due_at", "kind", "created_at")
  SELECT "id", "store_id", "subscription_id", "due_at", "kind", "created_at" FROM "billing_reminders";
DROP TABLE "billing_reminders";
ALTER TABLE "billing_reminders_new" RENAME TO "billing_reminders";
CREATE UNIQUE INDEX IF NOT EXISTS "billing_reminders_subscription_id_due_at_kind_key" ON "billing_reminders" ("subscription_id", "due_at", "kind");
CREATE INDEX IF NOT EXISTS "billing_reminders_store_id_idx" ON "billing_reminders" ("store_id");
