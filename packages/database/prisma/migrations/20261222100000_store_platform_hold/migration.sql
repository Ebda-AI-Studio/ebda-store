-- SUSPEND-TWO-HOLDS-1222: the platform's own hold on a store, kept apart from the billing pause, so paying never ends it.
-- Additive, nullable. NULL = no platform hold. The live copy is D1 (platform/0031 and 0032).
ALTER TABLE "stores"
  ADD COLUMN "platform_suspended_reason" TEXT,
  ADD COLUMN "platform_suspended_at" TIMESTAMP(3);

-- A store suspended before the two were kept apart: without a billing reason an admin did it; with one nobody can say, so it counts
-- as a hold until an admin lifts it.
UPDATE "stores"
   SET "platform_suspended_reason" = CASE WHEN "billing_suspended_reason" IS NULL THEN 'admin' ELSE 'unknown' END
 WHERE "status" = 'suspended' AND "platform_suspended_reason" IS NULL;
