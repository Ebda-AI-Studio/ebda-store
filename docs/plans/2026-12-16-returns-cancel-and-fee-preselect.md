# Returns: cancel after approval, delivery-fee preselect, COD-fee VAT check (money plan, 2026-12-16)

Rulings (Ahmad, DECISIONS.md): RETURN-CANCEL-1216 = A, RETURN-FEE-PRESELECT-1216 = A ("card refunds ALWAYS return the delivery fee"), COD-FEE-VAT-1216 = A.
Register rows 3354, 3238 (open part), COD fee VAT, and the second half of 3393. Money class: independent money review before merge.

## 1. Cancel a return after approval (row 3354, RETURN-CANCEL-1216)

Today: `RETURN_STATUSES` already has `cancelled` and every reader excludes it (`status NOT IN ('rejected','cancelled')`), but no op or route sets it, so a return approved by mistake (or left in Received) is a dead end.

- New money op `returnCancel` (packages/repo returns.ts), one `transactionSync`:
  - allowed from `approved`, `shipped`, `received`, `inspecting` (pending already has reject);
  - refused (409 `RETURN_REFUND_STARTED`) when a refund was claimed, started or paid (`refund_claimed_at`/`refunded_at` set, or any `return-wallet-share:` / refund_credit wallet row, or a gateway refund event for it), and for `completed` / `rejected` / `cancelled` (an already cancelled return answers the same state: idempotent, no second event);
  - moves NO money and NO stock: nothing was refunded, and the units it claimed are freed by the existing status filters (returned-quantity and refundable-balance readers already skip `cancelled`);
  - writes an `order_events` row (`return_cancelled`, actor, reason) and the audit log; the customer gets the existing status notice.
- Route `POST /stores/:storeId/returns/:returnId/cancel` with body `{ reason }` (1-300 chars): same permission as completing a return (`orders:refund`), store-scoped, audited; admin button "Cancel return" on the return page with a confirm dialog that says no money or stock moves (ar + en).
- Tests (workerd + StoreDO): approve -> cancel frees the units for a new return; a refund-claimed return refuses; second cancel is a no-op; two-store test (another store's return id is 404); refundable balance and the detectors unchanged.

## 2. Delivery fee on a return: card always returned, the rest preselected by reason (row 3238, RETURN-FEE-PRESELECT-1216)

Built and merged (#1479): the merchant chooses returned or kept, nothing preselected, card refunds stay full. Left, per the ruling:

- **Card (gateway) refunds:** the fee is returned, fixed. The dialog shows one line "Delivery fee returned" with no choice; the server ignores any `deliveryFee=kept` for a gateway method (rejects it with 400, never silently), and the preview equals the completion.
- **Other methods (cash, bank transfer, store credit, wallet):** preselect from the return's reason code (`defective`, `wrong_item`, `not_as_described` = the shop's fault -> returned; `changed_mind` -> kept; `other` or an item-less return -> nothing preselected). A return of an order cancelled before shipping -> returned. The merchant can change it; the choice is still sent with the completion and the server computes the amounts from it as today.
- Tests: modal (card has no radio; reason -> preselect; override works; `other` has none), server (card + `kept` is refused; preview == complete for each default).

## 3. COD-fee VAT (COD-FEE-VAT-1216)

Checked on main before building: the COD fee is ALREADY taxed like the delivery fee. `computeOrderAmounts` puts shipping and COD fee into the same `charges` base, VAT at the order's rate, included or excluded as the order says; the invoice carries a `cod_fee` line and the VAT split by line; the sale entry credits 4020 and the VAT is in 2100 (the sale takes it off the goods revenue, exactly as for shipping). So nothing changes in the amounts.

- This change adds a test that pins it: one order with goods, shipping and a COD fee at 14%, both price modes: total, tax, document lines and the journal all carry the fee's VAT; the delivery fee and the COD fee use the same rate.
- Not changed: whether the fee income (4020) and shipping income (4010) should be booked net of their VAT (today both are booked gross and the VAT is taken from goods revenue when prices include VAT). That is a books-presentation question for the accountant, not a rate question; flagged, not changed.

## 4. Second half of 3393: a declined payment link stays payable after cash is set

Cash can be set on an order whose online payment failed or was declined; the old payment link can still be paid at the gateway later.

- On `markCashOnDelivery`, mark the order's non-cash rows in `failed`/`pending`/`processing` as `cancelled` (reason `switched_to_cash`) and ask the provider to void the link when its adapter can.
- A capture that still arrives for an order with an open cash row is recorded, NOT aborted (M13): payment row kept, the order not double-counted, an alert raised for the merchant to refund.
- Test: failed link -> cash set -> late capture webhook is recorded and alerted, order stays cash, no double payment.

## Order of work and risk

1 (cancel) -> 2 (preselect) -> 3 (pinning test) -> 4 (late capture). Each is its own commit; 4 touches the payment webhook path and may split into its own PR if the review asks. No migration: `cancelled` and `order_events` exist; expand-only.
