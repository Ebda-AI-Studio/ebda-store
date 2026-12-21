-- Row 3638: what happened to the signup welcome mail ('sent' | 'failed' | 'skipped'), shown in the admin Newsletter list.
-- Production writes the StoreDO twin (packages/cf-schema/migrations/store 0015); this keeps Postgres (Node/tests) and the Prisma model in step.
-- Expand-only: two nullable columns, no backfill, no data change, RLS unchanged (the table already carries store_id and the strict policy).
-- No rollback file: the columns are nullable and unread by older code, so rolling the code back needs no schema change.

ALTER TABLE "newsletter_subscribers" ADD COLUMN IF NOT EXISTS "welcome_email_status" TEXT;
ALTER TABLE "newsletter_subscribers" ADD COLUMN IF NOT EXISTS "welcome_email_at" TIMESTAMP(3);
