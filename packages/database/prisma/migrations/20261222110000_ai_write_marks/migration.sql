-- Row 1058: what only the AI wrote on a product, so the undo of a Shopify import does not take it for the merchant's edit.
-- Production writes the StoreDO twin (packages/cf-schema/migrations/store 0019); this keeps Postgres (Node/tests) and the Prisma model in step.
-- Expand-only: two nullable columns, no backfill, no data change, RLS unchanged.
-- No rollback file: the columns are nullable and unread by older code, so rolling the code back needs no schema change.

ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "ai_only_updated_at" TIMESTAMP(3);
ALTER TABLE "product_categories" ADD COLUMN IF NOT EXISTS "source" TEXT;
