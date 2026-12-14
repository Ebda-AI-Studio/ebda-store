/**
 * The whole set of columns that describe a SCHEDULED plan change on `store_subscriptions`. Every write that drops the
 * scheduled change ("keep my plan", cancel at period end) spreads this ONE constant, so a column added to the set cannot be
 * forgotten at one call site (the resume path once cleared the plan and left the interval: a Business-yearly store was then
 * asked for the monthly price). tests/unit/pending-change-set.test.ts fails when a `pending*` column of the table is missing
 * here.
 */
export const CLEAR_PENDING_PLAN_CHANGE = {
  pendingPlanCode: null,
  pendingBillingInterval: null,
} as const;
