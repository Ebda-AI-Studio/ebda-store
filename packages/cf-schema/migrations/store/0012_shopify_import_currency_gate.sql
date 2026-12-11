-- Hand-written (Shopify cloner PR 3). A draft made by an import whose source prices were NOT read in EGP (or whose currency is
-- unknown) must not go live until the merchant has confirmed the prices (shopify_import_jobs.currency_acknowledged = 1). One rule
-- for EVERY path that can make a product active (product update, bulk status, CSV import, assistant, restore from archive):
-- it lives inside the store's database, so no caller can forget it. The check is job-first: a store with no unconfirmed
-- non-EGP import (nearly every store) pays one indexed lookup on the jobs table and nothing else.
-- Expand-only and idempotent; the StoreDO records it in `_migrations` as cf-0012_shopify_import_currency_gate and applies it once.
CREATE TRIGGER IF NOT EXISTS "products_import_currency_gate" BEFORE UPDATE OF "status" ON "products"
WHEN NEW."status" = 'active' AND OLD."status" IS NOT 'active'
  AND EXISTS (
    SELECT 1 FROM "shopify_import_jobs" j
     WHERE j."store_id" = NEW."store_id"
       AND j."currency_acknowledged" = 0
       AND j."source_currency" IS NOT 'EGP'
       AND EXISTS (
         SELECT 1 FROM "shopify_import_items" i
          WHERE i."job_id" = j."id" AND i."entity_id" = NEW."id" AND i."kind" = 'product'
       )
  )
BEGIN
  SELECT RAISE(ABORT, 'IMPORT_CURRENCY_NOT_ACKNOWLEDGED');
END;
