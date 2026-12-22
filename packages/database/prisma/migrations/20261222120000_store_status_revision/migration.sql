-- SUSPEND-TWO-HOLDS-1222: orders the copies of a store's status. Additive, with a default. The live copy, and the trigger that
-- moves it, are D1 (platform/0033 and 0034); nothing writes this column here.
ALTER TABLE "stores"
  ADD COLUMN "status_revision" INTEGER NOT NULL DEFAULT 0;
