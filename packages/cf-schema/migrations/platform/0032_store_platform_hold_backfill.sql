-- Hand-written (SUSPEND-TWO-HOLDS-1222). 0031 added the platform's own hold. For the stores that are suspended today:
--   * no billing reason: an admin suspended it, so the hold is `admin`;
--   * a billing reason: before 0031 a store suspended by an admin AND paused for a bill kept only the bill, so nobody can say which
--     it was. It counts as held (`unknown`) until an admin lifts it: nothing reopens by accident. A store that was only behind on
--     its bill stays closed after it pays, too, but can refund its customers: scripts/ops/store-holds-report.sql lists those for
--     an admin to clear after the deploy.
--
-- The release that is still running between this file and the deploy ignores both columns and behaves as before. The time is left
-- NULL: it is not known. Safe to run again BEFORE the deploy. Never after it: a store paused only for its bill then rightly has no
-- hold, and this would give it one.
UPDATE "stores"
   SET "platform_suspended_reason" = CASE WHEN "billing_suspended_reason" IS NULL THEN 'admin' ELSE 'unknown' END
 WHERE "status" = 'suspended' AND "platform_suspended_reason" IS NULL;
