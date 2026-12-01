# COD receipt sweep and undo of a courier statement import (2026-12-01)

Slice 1b of docs/plans/2026-11-14-gateway-payout-postings.md (shape C and the P0-3 remainder). Ruling PAYOUT-UNDO-1 (this PR). Builds on store#1184.

## What was found on main

The 2170 -> 1020 re-class already exists: `applyUnappliedCodReceipts` (ledger.ts, key `cod_apply:<order>:<n>`, amount recomputed from the ledger as min(parked, open 1020), hooked in `postOrderSaleJournal` and in a statement re-import). Kept as is (one key per fact, idempotent by recompute). Gaps: nothing APPLIES stale parked receipts (`codUnappliedReceipts` is a read-only detector with no caller), and there is no way to undo a wrong import.

## What must work

- Nightly (accounting-daily-close) a sweep applies receipts still parked on 2170 whose order is paid and has an open 1020 balance. Run twice = one entry. What the order cannot absorb stays on 2170 (clamped) and is reported once per change (rule 19: record, clamp, alert, never abort).
- A store_admin with a recent sign-in can undo an import by its journal entry: the batch entry and the `cod_apply` entries that cleared its lines are reversed, the lines are freed (`line_ref` renamed, `source` suffixed `:undone`) so the same statement can be imported again (posts exactly once), bank lines matched to the entry are un-matched, an audit row is written.

## Flows exercised (workerd StoreDO, `apps/api/workers-do/cod-import-undo.test.ts`)

undo then re-import then a third import; second undo; undo with an apply entry; bank un-match; refuse a sale entry / short reason / unknown id; cross-store undo; closed month re-import; sweep twice; sweep clamp; accounting off; two-store sweep.

## Must NOT change

Slice-1 entry shape and key `cod_import:<id>`; sale / COGS / refund entries; the S3-O7 rule; orders a statement paid STAY paid (listed in the response, `ordersStillPaid`); integer piastres; DR = CR; no row is deleted (undone lines stay for the audit trail).

## Done =

Tests green and red when the op is disabled (mutation check in the PR); `step-up-guarded-routes` covers the new route; typecheck + lint 0; undone lines excluded from the collected sum, the duplicate check, the repost scan, the apply plan and the reconciliation report.

## Closed months (Opus ruling on this PR)

A system entry posted into a closed month lands on the first open instant (`postEntry`), so the closed month never changes and the posting is never lost. This is deliberately better than a `needs_review` state; the re-import after an undo into a closed month is covered by a test.
