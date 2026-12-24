-- UNDO of store/0018_books_outbox_triggers.sql. NOT a migration while it lies here: see docs/runbooks/books-self-correct.md.
-- Removes the five triggers from every store. No data is lost: `books_outbox` stays and nothing fills it any more; the queued jobs
-- and the hourly repair book as they did before 0018.
DROP TRIGGER IF EXISTS "books_outbox_order_insert";
DROP TRIGGER IF EXISTS "books_outbox_order_paid";
DROP TRIGGER IF EXISTS "books_outbox_order_closed";
DROP TRIGGER IF EXISTS "books_outbox_return_completed";
DROP TRIGGER IF EXISTS "books_outbox_refund_recorded";
