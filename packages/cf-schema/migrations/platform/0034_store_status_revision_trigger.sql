-- Hand-written (SUSPEND-TWO-HOLDS-1222). Two copies of a store's status can reach its Durable Object in the wrong order. Every change
-- of the status or of a suspension reason moves `status_revision` up by one, whoever writes it (the previous release too), and the
-- object refuses a copy older than the one it holds. D1 counts the trigger's own write in `meta.changes`: callers test > 0, never = 1.
CREATE TRIGGER IF NOT EXISTS "stores_status_revision"
AFTER UPDATE OF "status", "billing_suspended_reason", "platform_suspended_reason" ON "stores"
WHEN OLD."status" IS NOT NEW."status"
  OR OLD."billing_suspended_reason" IS NOT NEW."billing_suspended_reason"
  OR OLD."platform_suspended_reason" IS NOT NEW."platform_suspended_reason"
BEGIN
  UPDATE "stores" SET "status_revision" = OLD."status_revision" + 1 WHERE "id" = NEW."id";
END;
