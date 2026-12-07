/**
 * The stages one `billing_reminders` row can carry (Ruling BILLING-REMINDERS-REBUILD-1).
 *
 * The allowed values live HERE, in code, and not in a database CHECK: widening a SQLite CHECK needs a table rebuild, which is a
 * destructive migration under the expand-only rule, and migration 0013 rebuilt the table once more WITHOUT that CHECK so a new
 * stage never needs another one. The sender validates a kind against this list before it writes (`assertBillingReminderKind` in
 * apps/api/src/services/billing/reminders.service.ts), and tests/unit/billing-reminder-kinds.test.ts fails if a kind outside this
 * list is written or if the sender and this list drift apart.
 */
/** the payment reminders: 7, 3, 1 days before and the day of a due date */
export const BILLING_PAYMENT_REMINDER_KINDS = ['d7', 'd3', 'd1', 'd0'] as const;
/** the grace-period stages (Ruling BILL-NOTICE-1) */
export const BILLING_GRACE_REMINDER_KINDS = ['grace_start', 'grace_d1', 'suspended'] as const;
export const BILLING_REMINDER_KINDS = [
  ...BILLING_PAYMENT_REMINDER_KINDS,
  ...BILLING_GRACE_REMINDER_KINDS,
] as const;
