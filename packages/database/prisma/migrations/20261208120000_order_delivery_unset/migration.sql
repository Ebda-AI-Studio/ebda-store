-- Whether an order was placed without any delivery price, so a receipt never depends on the prices of today.
-- Additive, nullable. NULL = placed before this was kept.
ALTER TABLE "orders" ADD COLUMN "delivery_unset" BOOLEAN;
