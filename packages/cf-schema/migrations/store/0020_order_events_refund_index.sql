-- StoreDO: every revenue figure sums the refunds booked on orders (`refundJoinsSql`, packages/repo/src/revenue.ts).
-- Without this index that walks every order event of the shop. The WHERE below must stay word for word the query's
-- `to_status IN (...)` list, or SQLite stops using the index (tests/unit/order-events-refund-index.test.ts).
CREATE INDEX IF NOT EXISTS "order_events_refund_idx" ON "order_events" ("order_id")
  WHERE "to_status" IN ('partial_refund_recorded', 'partial_return_restored');
