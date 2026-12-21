# RETIRE-PG ACCOUNTING-1 (register row 1083; ownership + first group)

Ownership (so builders do not collide, see #1648): builder1 takes the **accounting/** files of list B and C. NOT mine: `accounting-refund` and `accounting-partial-return` (parked with the refund set), `wallet-gl` (builder6, wallet), gold and b2b (builder2).

## PR 1 (this one): ledger core, 4 files, 10 cases -> `apps/api/workers-do/accounting-ledger-core.test.ts` (workerd + StoreDO SQLite)

| deleted Postgres file  | cases | where each went                                                                                                                                                                                                                                      |
| ---------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| accounting-coa-seed    | 1     | "chart of accounts": seeds every template account via the `seedCoa` stock op, idempotent, names, all system accounts                                                                                                                                 |
| journal-service        | 4     | "journal entries": balanced post (JE number), unbalanced refused (`JOURNAL_UNBALANCED`, nothing written), duplicate (source, sourceId) returns the first, reverse mirrors + marks reversed (+ reversing twice is a no-op)                            |
| sequence-service       | 4     | "journal numbers": first = 000001 then 000002, journal counter separate from other kinds, 20 concurrent posts unique. "throws on unknown kind" is a TypeScript guard of the Postgres service (the DO has fixed kinds): deleted under PG-NO-PORT-1222 |
| accounting-idempotency | 1     | "the sale journal is posted once": 5 parallel postings leave exactly the sale and the cost entry                                                                                                                                                     |

## Next groups (same owner, 10-15 files each)

supplier-service, supplier-route-clear, accounting-stock-adjustment, accounting-expense-lifecycle, expense-ocr, bank-reconcile-difference, profit-anomaly (+revenue-floor); then reports (financial-reports, tax-report, analytics-rollup, ledger-order-state, rfm-guest-key); then PO/stock (po-service, po-receive-concurrency, reorder-scan, reorder-per-variant, deadstock-scan, backorder-\*), owner-money-decisions, accounting-sale. Each case is ported before its PG file is deleted; a Postgres-only mechanism is deleted with a mapping line here.
