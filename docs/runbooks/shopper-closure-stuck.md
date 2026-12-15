# Shopper account closure stuck (P1 "Shopper closure stopped after the store erase")

A shopper's own closure (`POST /auth/me/erase`) erases the store data first (one atomic StoreDO section), then the sign-in record.
If the second step fails twice, the account is locked (inactive, sessions revoked), the shopper gets a 503 `ERASURE_INCOMPLETE`,
and this P1 fires with the store id and user id only.

- The daily `pending-erasure-sweep-daily` cron (03:30 UTC, `data-retention.ts`) handles every account that has an erasure ledger row
  but no `erased_at`. It NEVER erases a live account. Per account:
  1. **Still active** (e.g. the lock failed at closure time): the sweep locks it first (inactive + sessions revoked). A `suspended`
     or `inactive` account is already locked and is left as is. If the lock fails the account is not erased and a try is counted.
  2. **Locked, no new open order/return**: the full erasure is replayed (idempotent) and the retry row is cleared. A failure to clear
     the retry row after a successful erase is logged only; it is not counted as a failed erase.
  3. **New open order or return created after the ledger row** (the shopper ordered again after the closure began; open orders/returns
     from before the closure are ignored on a replay, a merchant erase can leave a return behind): the erasure replays with the open-order refusal
     ON, so nothing is erased. The account stays locked, a try is counted, and a P1 "Shopper closure refused: account ordered again
     after the store erase" fires on the first sweep. A human settles the order, then finishes it (below).
     Backoff is 1h, 2h, 4h ... up to 24h per user; from the 3rd failed sweep (any other failure) it raises the P1 "Shopper account closure
     is stuck".
- To finish it by hand: the merchant erase route `POST /stores/:storeId/customers/:customerId/erase` (idempotent), or
  `AuthService.eraseAccount(userId, { actorId: 'system', storeHint: storeId })`.
- The ledger row lives 30 days; finish before it expires.
