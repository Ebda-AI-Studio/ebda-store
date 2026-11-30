# 2026-11-11 - T01 order money edges

- S3-X6 (Ruling T01-SHIP-1): a failed shipping lookup refuses checkout / admin manual orders with `SHIPPING_UNAVAILABLE` (503) instead of booking 0 shipping. Admin override still works. On the Durable Object path the change is in `packages/repo/src/do/admin-order.ts` (Ruling T01-SHIP-1b); the storefront shows its own message for the code.
- S3-O10 (Ruling T01-CANCEL-1): shoppers cancel their own pending, unpaid COD order from the account order page (`POST /stores/:storeId/my-orders/:orderId/cancel`, a shopper write under `/stores/:storeId` with CSRF, store binding and impersonation guards; see Ruling T01-CANCEL-1b). Route table manifest updated.
- S3-O7 (Ruling T01-COD-1): COD stays paid on Delivered / Mark paid (MONEYB-7); courier remittance import is report-only by design, now pinned by a test. (superseded by S3-O7 in #735: a matching courier statement line pays a delivered order)
