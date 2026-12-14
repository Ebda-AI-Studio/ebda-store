-- Ruling BILLING-REMINDERS-REBUILD-1: `billing_reminders.kind` has no CHECK constraint any more. The allowed kinds (the payment reminders
-- d7/d3/d1/d0 and the grace stages grace_start/grace_d1/suspended) are validated in code (BILLING_REMINDER_KINDS in @ebda/shared, enforced
-- by assertBillingReminderKind and tests/unit/billing-reminder-kinds.test.ts), so a new stage never needs another constraint change.
-- The D1 twin is platform migration 0013, which rebuilds the table without the CHECK. Postgres only remains as the CI integration
-- database, where claiming a grace stage must work as it does on D1; dropping a CHECK is metadata only (no rows are touched).
ALTER TABLE "billing_reminders" DROP CONSTRAINT IF EXISTS "billing_reminders_kind_check";
