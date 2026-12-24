# SUSPEND-TWO-HOLDS-1222 - our suspension and a billing pause are two separate holds

Proposed 2026-12-22 (security finding, P1). Points 4 and 5 wait for Ahmad's word at the PR.

**The bug.** `stores.status = suspended` plus one billing reason stood for two different things. When we suspended a store that was already paused for its bill, nothing recorded our suspension: paying the bill opened the store, and its owner could then delete it. The reverse was broken too: opening an unpaid store left the billing reason on the row, so billing could never pause it again, and a store we had suspended did not record that it stopped paying.

**The rule.**

1. Two columns on `stores`: `billing_suspended_reason` (the bill) and `platform_suspended_reason` (`admin`). A store is open only when neither holds it. Nothing writes `unknown`.
2. A payment, a plan or a bigger store limit ends the billing pause only. While our hold is on, the store stays closed, nobody is told "your store is back", and our team gets an alert with the store id.
3. Billing writes the bill down also on a store we hold. Not on a store that was closed when we suspended it: it was not trading, and a payment must not publish it.
4. Lifting our suspension ends only our hold. With a bill open the store stays paused for it. A store that ONLY its bill had closed can still be opened by a super admin, as before; its billing reason is then cleared, so billing can pause it again. A store an admin sets to closed (`inactive`) is closed whatever held it, and a payment does not open it.
5. PAY-REOPENS-NOW-1222 (Ahmad: "if a store is paused because of billing, then paying must open it immediately"): this covers stores paused before the release too. The migration holds a suspended store only when it has no billing reason, or when a record says one of us suspended it after that pause began with no reactivation since (the suspension note in `trust_requests`, or a platform audit row). Every other store with a bill is paused for its bill only and opens in the payment confirmation itself. Risk: a suspension we made that left no record opens by paying. `scripts/ops/store-holds-before-deploy.sql` (read-only) lists those stores before the migration runs.
6. While our hold is on, the platform's rules win over the billing ones: the merchant reads our reason and can appeal, and can still pay. On a store an admin suspended they cannot refund on their own; a super admin refunds for them (SUSPEND-REFUND-1).
7. A suspension needs a written reason on all three admin routes. Lifting it does not; a reason sent along is written to the audit log.
8. The hourly directory repair never writes `suspended` to the D1 row (this narrows NZ-D14). A copy (the store's object, or an old Postgres row) may be older than a payment. A store object that still says suspended for an open store is corrected from D1; a Postgres row that says so is only alerted. Risk: a suspension that reached a copy and never reached D1 is not applied by the repair; the alert or the queued retry is what remains.

**Enforced by.** `apps/api/src/services/store-holds.ts` is the only writer (`tests/unit/store-opening-writers.test.ts` fails on another one); `apps/api/workers-do/store-two-holds-d1.test.ts` runs every payment path on the production runtime; `tests/unit/platform-hold.test.ts` covers every combination of the two holds.

**Cost if wrong.** Too strict: a merchant who paid stays closed until an admin looks (the alert says so). Too loose: a store we closed for abuse opens itself by paying.
