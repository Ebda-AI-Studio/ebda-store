# Refund-over-charge daily reconcile sweep (B1.5)

Follow-up to store#1173 (ruling `docs/rulings/MONEY-FACT-STORE-1.md`, canon M13: record, clamp, alert, never abort).
#1173 clamps `payments.refunded_amount` to the charge in `applyRefundWebhook`; the ruling says the column alone then hides the
overshoot ("a reconcile reading only the column misses it until the alert is read") and that the daily sweep is not built.
This plan builds it, plus the live-verification plan for #1173.

## Four lines

- Must work: every night each store's refunds are compared with what was charged, at three levels; an overshoot is recorded
  once, alerted once per CHANGE, and never aborts or throws.
- Flows exercised: workerd DO tests (real SQLite DO), node twin in packages/repo/test, daily-close job unit test with the money stub.
- Must NOT change: `applyRefundWebhook` and its clamp, `refundableBalance`, any refund writer, the ledger (the sweep posts no
  journal entry), `payments.refunded_amount` values (the sweep reads, never "fixes" the column).
- Done: tests green incl. two-store + run-twice + accounting-off; mutation proofs red; PR with Verified / Not verified /
  Cost-if-wrong / Mutation check.

## What the sweep detects (read-only SQL, per store DO)

1. Payment level (the clamp hides it): `payments.refunded_amount > amount` (pre-#1173 rows, any writer that skipped the cap)
   OR `json_extract(metadata,'$.refundExcessMinor') > 0` (excess #1173 recorded but clamped out of the column).
   Overshoot = max(refunded_amount - amount, refundExcessMinor).
2. Order level, all channels: `refundableBalance(db, storeId, orderId).refundable < 0` (provider + InstaPay + manual + store
   credit + wallet give-backs + manual return payouts beyond what was paid). Overshoot = -refundable. Candidate orders come
   from SQL: orders that have any payment with `refunded_amount > 0` or a wallet refund / manual-return row; the existing
   helper is reused so the definition of "refunded" stays in ONE place.
3. NOT in scope: ledger-level (refund journal credits vs the sale). The trial-balance scan and refund-journal-repair already
   own ledger drift; a third copy of that logic would diverge. Said plainly in the PR.

Per finding key `refund_over:<orderId>` the sweep takes the larger overshoot across levels 1 and 2.

## Record, clamp, alert (never abort)

New money op `refundOverchargeSweep` in new file `packages/repo/src/do/refund-reconcile.ts`, registered in `money-ops.ts`
(union, op list, dispatch) and `repo-factory.ts` (`storeMoney(...).refundOverchargeSweep()`), same shape as `trialBalance`.

- Report-once per change: `do_flags` row `refund_over_reported:<orderId>` holds the last reported overshoot (same flagGet/flagSet
  shape as `cod_payable_reported:*` in payouts-journals.ts). Overshoot differs from the flag -> RECORD + report + set flag. Same value
  -> nothing (run-twice is a no-op). Overshoot back to 0 -> flag deleted (a later new overshoot alerts again).
- Record: one `payment_events` row, `event_type = 'refund_over_reconciled'`, details `{ level, chargedMinor, refundedMinor, overMinor,
previousReportedMinor }`, on the order's latest payment (an order with no payment row: no event, alert only).
- Clamp: the sweep never edits `refunded_amount` (already clamped by #1173; a historical row above the charge is left as the
  fact it is, the event carries the figure). No CHECK is added (ruling).
- Alert: the op RETURNS `{ scanned, found, changed: [{orderId, orderNumber, level, overMinor, chargedMinor, refundedMinor}], capped }`;
  the job calls `alertRefundOvercharge(store, changed)` (new `apps/api/src/lib/accounting/refund-overcharge-alerts.ts`, same style
  as cod-repost-alerts.ts): ONE P1 `sendAlert` per store per night listing counts and amounts (no customer data), source
  `cron.refund-overcharge`. Alert failure is caught and logged, never fails the job; the flag is set inside the DO section
  before the alert, so a failed alert is reported next night only if the figure changes (the event row is the durable record;
  accepted, noted in Cost-if-wrong).
- Bounded: at most 500 candidate orders per pass, ordered by order id after a `refund_over_cursor` flag (wraps), `capped: true`
  surfaces in the log. Never throws: per-order errors are caught into `errors[]` and the pass continues.

## Wiring

`accounting-daily-close.ts`: a new `step.run('refund-overcharge-<id>')` per store. It does NOT use the accountingEnabled list:
over-refunds happen on stores with accounting off, so the step iterates every operational store via its own
`storeDirectory(storeFilter(event, () => true))` (default taken; if you want it accounting-only it is one filter change). The sweep
itself reads payments/orders only, never the ledger, so accounting off cannot break it.
`tests/unit/jobs-money-on-do.test.ts`: add `refundOverchargeSweep: vi.fn(async () => ({ scanned: 0, found: 0, changed: [], capped: false }))`
to the `money` stub (else the daily-close tests go red).

## Tests

- workerd (`apps/api/workers-do/refund-overcharge-sweep.test.ts`): (a) payment over charge found, event + flag written, alert payload
  returned; (b) run twice -> second pass `changed: []`, one event only; (c) overshoot grows -> reported again; resolves -> flag cleared;
  (d) `refundExcessMinor` metadata with clamped column detected; (e) order-level cross-channel (card + store credit) over-refund via
  `refundableBalance`; (f) two-store: store B's over-refund never appears in store A's sweep and A's flags/events untouched;
  (g) accounting off store: still found, no journal entry created, trial balance unchanged; (h) a throwing order row does not stop the pass.
- node twin: `packages/repo/test/do-refund-overcharge-sweep.test.ts` (a, b, c, d, f on the node SQLite harness).
- unit: daily-close test that the step runs per store and an alert failure does not fail the job.

## Mutation checks (each = one Edit, one plain test command, Edit to restore)

M1 drop the `store_id` scope in the candidate query -> two-store RED. M2 delete the flag compare (always report) -> run-twice RED.
M3 ignore `refundExcessMinor` -> (d) RED. M4 make the sweep write `refunded_amount` -> "column untouched" assertion RED.
M5 `throw` on a bad row -> (h) RED. M6 skip the flag clear -> (c) RED.

## Rollout / risk

Read + one event row + one flag row per finding; no migration (do_flags and payment_events exist), expand-only. Deploy via the normal gate.
Cost if wrong: a missed overshoot stays visible only in the #1173 event + metadata (no worse than today); a false positive is one P1 alert
per store per change. Nothing moves money.

## Live verification plan for #1173 (Amelia QA store, test/sandbox only, no real money)

What can be proved WITHOUT a provider event (read-only, safe now):

1. On Amelia, list payments with refunds: `refunded_amount`, `amount`, `metadata.refundExcessMinor`, and `payment_events` of type
   `refund_exceeds_charge`, through the admin payment-events / order timeline (or the DO read client). Expect zero `refunded_amount > amount`
   (invariant the clamp must hold) and the shipped commit = main tip (rule 23).
2. Manual-refund path (a different writer): create an Amelia test order paid by a manual/test method, refund it in full, then try a second
   refund -> must be refused by the refundable-balance cap (negative case); `refunded_amount` stays at the charge.
   What CANNOT be proved without a real provider event: the over-charge branch itself needs a COMPLETED Paymob/Kashier refund or chargeback
   webhook whose settled total exceeds the payment. That is reachable ONLY by a signed sandbox/test-mode event from the provider
   (refund a test-mode transaction twice from the provider's sandbox dashboard, or a sandbox chargeback), delivered to the Amelia webhook
   URL. A hand-crafted event is impossible without the provider secret (rule 16), so I will not craft one. The branch is covered in
   `packages/repo/test/do-payments.test.ts` ("refund beyond the charge (M13)", 3 tests). Ahmad/controller decision: whether to run the
   sandbox double-refund on Amelia; until then #1173 is MERGED-VERIFIED-BY-TEST, NOT verified live for the over-charge branch.
   After the sweep deploys, the same sandbox event also proves the sweep on Amelia (next nightly run raises one P1, a second night raises none).

## As built in #1332 (2026-12-07; this section wins over the text above)

- One night checks up to 2,000 orders per store in pages of 500 and goes on from its saved place the next night.
- The page is a job step of its own: if it is not delivered it is sent again, without running the check again.
- The op also returns `unchanged` and `errors`; stores that could not be checked are named in one low-priority alert per night.
- No false alarm on correct returns: cash, bank transfer, store credit in the wallet and store credit outside it, orders partly paid
  from the wallet, at once and line by line (`apps/api/workers-do/refund-overcharge-sweep.test.ts`).
