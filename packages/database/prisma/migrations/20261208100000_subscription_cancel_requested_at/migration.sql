-- RECEIPT-THEN-CANCEL-1: when the merchant last pressed cancel, to tell a receipt sent before it from one sent after it.
-- Additive, nullable. NULL = cancelled before the time was kept.
ALTER TABLE "store_subscriptions" ADD COLUMN "cancel_requested_at" TIMESTAMP(3);
