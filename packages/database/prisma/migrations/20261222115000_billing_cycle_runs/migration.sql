-- BILLING-SWEEPS-1221 (register row 3504): one row per Cairo day and mode of the daily billing sweeps (shadow or live). Production reads and
-- writes the D1 twin (packages/cf-schema migrations/platform 0029); this Postgres table keeps Node/tests and the Prisma model in step.
-- Expand-only: a new table, nothing existing changes.
CREATE TABLE "billing_cycle_runs" (
  "day" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMP(3),
  "summary_json" TEXT,

  CONSTRAINT "billing_cycle_runs_pkey" PRIMARY KEY ("day", "mode")
);
