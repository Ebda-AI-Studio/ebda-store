-- Redemption caps on an automatic promotion: how many times it may be used in total and per customer.
-- NULL = unlimited, so every existing promotion keeps its current behaviour.
ALTER TABLE "promotions"
ADD COLUMN "max_redemptions_total" INTEGER;
ALTER TABLE "promotions"
ADD COLUMN "max_redemptions_per_customer" INTEGER;
