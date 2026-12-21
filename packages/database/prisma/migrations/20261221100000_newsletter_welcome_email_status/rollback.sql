-- Rollback for 20261221100000_newsletter_welcome_email_status (drops only the two columns this migration added).
ALTER TABLE "newsletter_subscribers" DROP COLUMN IF EXISTS "welcome_email_at";
ALTER TABLE "newsletter_subscribers" DROP COLUMN IF EXISTS "welcome_email_status";
