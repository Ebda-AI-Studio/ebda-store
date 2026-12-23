-- StoreDO: indexes for reads that walked every row on a path that runs often. Each one is chosen with the bound values
-- prisma-lite sends (tests/unit/hot-path-indexes.test.ts). Each is partial on conditions its query writes literally: the
-- DO has no ANALYZE, so a plain composite index would also be picked up by other reads of the same table and could make
-- them walk more. A partial index's WHERE must stay as the query writes it.

-- Hourly payment-abandonment sweep: it walked every order older than the threshold.
CREATE INDEX IF NOT EXISTS "orders_sweep_unpaid_idx" ON "orders" ("store_id", "status", "payment_status", "created_at")
  WHERE "payment_gateway_abandoned_at" IS NULL AND "deleted_at" IS NULL;
-- Hourly status-fanout sweep, claimed but never completed: it walked every order.
CREATE INDEX IF NOT EXISTS "orders_fanout_unfinished_idx" ON "orders" ("store_id", "status_fanout_claimed_at")
  WHERE "status_fanout_completed_at" IS NULL AND "status_fanout_claimed_at" IS NOT NULL;
-- The same sweep, requested but never claimed: it walked every order of the four statuses.
CREATE INDEX IF NOT EXISTS "orders_fanout_unclaimed_idx" ON "orders" ("store_id", "status_fanout_requested_at")
  WHERE "status_fanout_claimed_at" IS NULL AND "status_fanout_requested_at" IS NOT NULL;
-- Checkout with a coupon limited per buyer: a guest's earlier uses were counted by walking every order.
CREATE INDEX IF NOT EXISTS "orders_coupon_uses_idx" ON "orders" ("store_id", "coupon_code")
  WHERE "coupon_code" IS NOT NULL;

-- Price ceiling of the shop's price filter: the dearest variant of a public product.
CREATE INDEX IF NOT EXISTS "product_variants_price_idx" ON "product_variants" ("price" DESC, "id")
  WHERE "price" IS NOT NULL;
