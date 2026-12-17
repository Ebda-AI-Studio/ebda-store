-- COST-MEASURE-1217: one row per Workers AI model call (measuring only) and its daily roll-up. Production reads and writes the D1 twin
-- (packages/cf-schema migrations/platform 0028); these Postgres tables keep Node/tests and the Prisma model in step. Expand-only: new tables.
CREATE TABLE "ai_call_meter" (
  "id" TEXT NOT NULL,
  "store_id" TEXT,
  "feature" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "input_tokens" INTEGER,
  "output_tokens" INTEGER,
  "cached_input_tokens" INTEGER,
  "neurons_milli" INTEGER,
  "rate_version" TEXT,
  "rate_note" TEXT,
  "calls" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ai_call_meter_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_call_meter_store_id_created_at_idx" ON "ai_call_meter"("store_id", "created_at" DESC);
CREATE INDEX "ai_call_meter_created_at_idx" ON "ai_call_meter"("created_at");

ALTER TABLE "ai_call_meter" ADD CONSTRAINT "ai_call_meter_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ai_call_meter_daily" (
  "id" TEXT NOT NULL,
  "store_id" TEXT,
  "day" TEXT NOT NULL,
  "feature" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "rate_version" TEXT NOT NULL DEFAULT 'none',
  "calls" INTEGER NOT NULL,
  "unknown_calls" INTEGER NOT NULL DEFAULT 0,
  "input_tokens" INTEGER NOT NULL DEFAULT 0,
  "output_tokens" INTEGER NOT NULL DEFAULT 0,
  "cached_input_tokens" INTEGER NOT NULL DEFAULT 0,
  "neurons_milli" INTEGER NOT NULL DEFAULT 0,
  "upper_bound_calls" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ai_call_meter_daily_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_call_meter_daily_day_idx" ON "ai_call_meter_daily"("day");
CREATE INDEX "ai_call_meter_daily_store_id_day_idx" ON "ai_call_meter_daily"("store_id", "day");

ALTER TABLE "ai_call_meter_daily" ADD CONSTRAINT "ai_call_meter_daily_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
