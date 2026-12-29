-- Keep the Node/test Postgres path compatible with the authoritative StoreDO schema.
-- Existing promotions remain ordinary, and CouponType is unchanged.
ALTER TABLE "promotions"
ADD COLUMN "buy_one_get_one_free" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "promotions"
ADD COLUMN "buy_one_get_one_mix_products" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "order_items"
ADD COLUMN "free_quantity" INTEGER NOT NULL DEFAULT 0;
