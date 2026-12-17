-- COST-MEASURE-1217: one row per Workers AI model call (measuring only). Production reads and writes the D1 twin
-- (packages/cf-schema migrations/platform 0028); this Postgres table keeps Node/tests and the Prisma model in step. Expand-only: a new table.
CREATE TABLE "ai_call_meter" (
  "id" TEXT NOT NULL,
  "store_id" TEXT,
  "feature" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "input_tokens" INTEGER,
  "output_tokens" INTEGER,
  "neurons_milli" INTEGER,
  "rate_version" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ai_call_meter_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_call_meter_store_id_created_at_idx" ON "ai_call_meter"("store_id", "created_at" DESC);
CREATE INDEX "ai_call_meter_created_at_idx" ON "ai_call_meter"("created_at");

ALTER TABLE "ai_call_meter" ADD CONSTRAINT "ai_call_meter_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
