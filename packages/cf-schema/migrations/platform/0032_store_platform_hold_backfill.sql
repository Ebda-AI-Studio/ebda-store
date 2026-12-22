-- Hand-written (SUSPEND-TWO-HOLDS-1222). 0031 added the platform's own hold; before it, a store suspended by an admin AND paused
-- for an unpaid bill kept only the bill, so paying reopened it. For the stores suspended today nobody can say which it was, so
-- each one counts as held (`unknown`) until an admin lifts it: nothing reopens by accident. A store that was only behind on its
-- bill stays closed after it pays, too: scripts/ops/store-holds-report.sql lists those for an admin to clear after the deploy.
--
-- The release that is still running between this file and the deploy ignores both columns and behaves as before. The time is left
-- NULL: it is not known. Safe to run again BEFORE the deploy. Never after it: a store paused only for its bill then rightly has no
-- hold, and this would give it one.
UPDATE "stores"
   SET "platform_suspended_reason" = 'unknown'
 WHERE "status" = 'suspended' AND "platform_suspended_reason" IS NULL;
