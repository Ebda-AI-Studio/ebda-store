-- Hand-written (BOOKS-SELF-CORRECT-1, step 1; BOOKS-REPAIR-STEP1-1222). While the store's switch `do_flags.books_self_correct` is 1,
-- every write that makes a money fact leaves one row in `books_outbox` in the SAME statement; the store's alarm posts the entry later
-- (packages/repo/src/do/books-outbox.ts). No switch row = off = nothing is written. Triggers, so no present or future writer can forget it.
-- A trigger here must never stop a payment: OR IGNORE swallows any constraint of `books_outbox`, and its id is random (no AUTOINCREMENT,
-- which refuses every insert once its counter is used up).
-- `books_load` is raised while a backup is restored: restored rows are history, not new money facts.
-- Courier receipts need no row: the statement import posts them in its own section (do/stock-books.ts).
-- Expand-only and idempotent. Rollback: turn the switch off. Only DROP TRIGGER books_outbox_* helps against a trigger that cannot
-- run at all (SQLite prepares its body with every write that can fire it, switch or no switch), so 0017 must come first.
CREATE TRIGGER IF NOT EXISTS "books_outbox_order_insert" AFTER INSERT ON "orders"
WHEN NEW."payment_status" = 'paid'
  AND EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_self_correct' AND "value" = 1)
  AND NOT EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_load')
BEGIN
  INSERT OR IGNORE INTO "books_outbox" ("id", "kind", "order_id", "created_at", "due_at")
    VALUES (lower(hex(randomblob(16))), 'sale', NEW."id", CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000);
END;
CREATE TRIGGER IF NOT EXISTS "books_outbox_order_paid" AFTER UPDATE OF "payment_status" ON "orders"
WHEN NEW."payment_status" = 'paid' AND OLD."payment_status" IS NOT 'paid'
  AND EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_self_correct' AND "value" = 1)
  AND NOT EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_load')
BEGIN
  INSERT OR IGNORE INTO "books_outbox" ("id", "kind", "order_id", "created_at", "due_at")
    VALUES (lower(hex(randomblob(16))), 'sale', NEW."id", CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000);
END;
CREATE TRIGGER IF NOT EXISTS "books_outbox_order_closed" AFTER UPDATE OF "status" ON "orders"
WHEN NEW."status" IN ('cancelled', 'refunded') AND NEW."status" IS NOT OLD."status" AND OLD."payment_status" <> 'unpaid'
  AND EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_self_correct' AND "value" = 1)
  AND NOT EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_load')
BEGIN
  INSERT OR IGNORE INTO "books_outbox" ("id", "kind", "order_id", "created_at", "due_at")
    VALUES (lower(hex(randomblob(16))), 'refund', NEW."id", CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000);
END;
CREATE TRIGGER IF NOT EXISTS "books_outbox_return_completed" AFTER UPDATE OF "status" ON "returns"
WHEN NEW."status" = 'completed' AND OLD."status" IS NOT 'completed' AND NEW."type" IN ('return', 'refund')
  AND EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_self_correct' AND "value" = 1)
  AND NOT EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_load')
BEGIN
  INSERT OR IGNORE INTO "books_outbox" ("id", "kind", "order_id", "created_at", "due_at")
    VALUES (lower(hex(randomblob(16))), 'refund', NEW."order_id", CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000);
END;
CREATE TRIGGER IF NOT EXISTS "books_outbox_refund_recorded" AFTER INSERT ON "order_events"
WHEN NEW."to_status" IN ('partial_refund_recorded', 'backorder_line_cancelled')
  AND EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_self_correct' AND "value" = 1)
  AND NOT EXISTS (SELECT 1 FROM "do_flags" WHERE "name" = 'books_load')
BEGIN
  INSERT OR IGNORE INTO "books_outbox" ("id", "kind", "order_id", "created_at", "due_at")
    VALUES (lower(hex(randomblob(16))), 'refund', NEW."order_id", CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000);
END;
