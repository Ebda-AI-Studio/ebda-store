-- Hand-written (Ruling PAYOUT-SCHEMA-1). Widens journal_entries.source to 'gateway_payout', 'cod_remittance' and 'bank_import'.
-- SQLite cannot alter a CHECK, so the table is rebuilt. DROP TABLE on the parent CASCADES into journal_lines and nulls
-- bank_transactions.matched_journal_entry_id even with foreign keys deferred (proved in
-- packages/cf-schema/test/store-template-current.test.ts), so every dependent row is copied out first and restored after,
-- and a guard insert aborts the whole migration (one transaction, run by the StoreDO runner) if any count differs.
-- Expand-only: the new CHECK is a strict superset, so the previous release keeps writing its sources unchanged.
-- Re-running it is a harmless re-copy. No SQL comment below may contain a semicolon (the runner splits on them).

DROP TABLE IF EXISTS "_je_bak_0007";
DROP TABLE IF EXISTS "_jl_bak_0007";
DROP TABLE IF EXISTS "_bt_bak_0007";
DROP TABLE IF EXISTS "_guard_0007";
CREATE TABLE "_je_bak_0007" AS SELECT * FROM "journal_entries" ORDER BY rowid;
CREATE TABLE "_jl_bak_0007" AS SELECT * FROM "journal_lines" ORDER BY rowid;
CREATE TABLE "_bt_bak_0007" AS SELECT "id", "matched_journal_entry_id" FROM "bank_transactions" WHERE "matched_journal_entry_id" IS NOT NULL;

DROP TABLE "journal_entries";

CREATE TABLE "journal_entries" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "entry_number" TEXT NOT NULL,
  "posted_at" INTEGER NOT NULL,
  "source" TEXT NOT NULL,
  "source_id" TEXT,
  "reversed_by_id" TEXT,
  "memo" TEXT,
  "memo_ar" TEXT,
  "status" TEXT NOT NULL DEFAULT 'posted',
  "posted_by" TEXT,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "journal_entries_reversed_by_id_fkey" FOREIGN KEY ("reversed_by_id") REFERENCES "journal_entries" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "journal_entries_source_chk" CHECK ("source" IN ('order', 'refund', 'purchase_order', 'expense', 'stock_adjustment', 'manual', 'period_close', 'opening_balance', 'gateway_payout', 'cod_remittance', 'bank_import')),
  CONSTRAINT "journal_entries_status_chk" CHECK ("status" IN ('posted', 'reversed', 'draft'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "journal_entries_reversed_by_id_key" ON "journal_entries" ("reversed_by_id");
CREATE UNIQUE INDEX IF NOT EXISTS "journal_entries_store_id_entry_number_key" ON "journal_entries" ("store_id", "entry_number");
CREATE INDEX IF NOT EXISTS "journal_entries_store_id_posted_at_idx" ON "journal_entries" ("store_id", "posted_at" DESC);
CREATE INDEX IF NOT EXISTS "journal_entries_source_source_id_idx" ON "journal_entries" ("source", "source_id");
CREATE INDEX IF NOT EXISTS "journal_entries_store_id_status_idx" ON "journal_entries" ("store_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "journal_entries_store_source_source_id_unique" ON "journal_entries" (store_id, source, source_id) WHERE source_id IS NOT NULL;

INSERT INTO "journal_entries" ("id", "store_id", "entry_number", "posted_at", "source", "source_id", "reversed_by_id", "memo", "memo_ar", "status", "posted_by", "created_at")
  SELECT "id", "store_id", "entry_number", "posted_at", "source", "source_id", NULL, "memo", "memo_ar", "status", "posted_by", "created_at" FROM "_je_bak_0007" ORDER BY rowid;
UPDATE "journal_entries" SET "reversed_by_id" = (SELECT b."reversed_by_id" FROM "_je_bak_0007" b WHERE b."id" = "journal_entries"."id") WHERE "id" IN (SELECT "id" FROM "_je_bak_0007" WHERE "reversed_by_id" IS NOT NULL);
INSERT INTO "journal_lines" ("id", "entry_id", "account_id", "debit", "credit", "currency", "fx_rate", "original_amount", "line_memo", "line_memo_ar", "ref_table", "ref_id", "created_at")
  SELECT "id", "entry_id", "account_id", "debit", "credit", "currency", "fx_rate", "original_amount", "line_memo", "line_memo_ar", "ref_table", "ref_id", "created_at" FROM "_jl_bak_0007" ORDER BY rowid;
UPDATE "bank_transactions" SET "matched_journal_entry_id" = (SELECT b."matched_journal_entry_id" FROM "_bt_bak_0007" b WHERE b."id" = "bank_transactions"."id") WHERE "id" IN (SELECT "id" FROM "_bt_bak_0007");

CREATE TABLE "_guard_0007" ("ok" INTEGER NOT NULL CHECK ("ok" = 1));
INSERT INTO "_guard_0007" ("ok") SELECT CASE WHEN
  (SELECT count(*) FROM "journal_entries") = (SELECT count(*) FROM "_je_bak_0007")
  AND (SELECT count(*) FROM "journal_lines") = (SELECT count(*) FROM "_jl_bak_0007")
  AND (SELECT count(*) FROM "journal_entries" WHERE "reversed_by_id" IS NOT NULL) = (SELECT count(*) FROM "_je_bak_0007" WHERE "reversed_by_id" IS NOT NULL)
  AND (SELECT count(*) FROM "bank_transactions" WHERE "matched_journal_entry_id" IS NOT NULL) = (SELECT count(*) FROM "_bt_bak_0007")
  AND (SELECT COALESCE(sum("debit"), 0) FROM "journal_lines") = (SELECT COALESCE(sum("debit"), 0) FROM "_jl_bak_0007")
  AND (SELECT COALESCE(sum("credit"), 0) FROM "journal_lines") = (SELECT COALESCE(sum("credit"), 0) FROM "_jl_bak_0007")
  THEN 1 ELSE 0 END;

DROP TABLE "_guard_0007";
DROP TABLE "_je_bak_0007";
DROP TABLE "_jl_bak_0007";
DROP TABLE "_bt_bak_0007";
