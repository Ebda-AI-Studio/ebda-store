# SUSPEND-TWO-HOLDS-1222 - our suspension and a billing pause are two separate holds

Proposed 2026-12-22 (security finding, P1). Points 4 and 5 wait for Ahmad's word at the PR.

**The bug.** `stores.status = suspended` plus one billing reason stood for two different things. When we suspended a store that was already paused for its bill, nothing recorded our suspension: paying the bill opened the store, and its owner could then delete it. The reverse was broken too: opening an unpaid store left the billing reason on the row, so billing could never pause it again, and a store we had suspended did not record that it stopped paying.

**The rule.**

1. Two columns on `stores`: `billing_suspended_reason` (the bill) and `platform_suspended_reason` (`admin`, or `unknown` for a store suspended before this rule). A store is open only when neither holds it.
2. A payment, a plan or a bigger store limit ends the billing pause only. While our hold is on, the store stays closed, nobody is told "your store is back", and our team gets an alert with the store id.
3. Billing writes the bill down also on a store we hold. Not on a store that was closed when we suspended it: it was not trading, and a payment must not publish it.
4. Lifting our suspension ends only our hold. With a bill open the store stays paused for it. A store that ONLY its bill had closed can still be opened by a super admin, as before; its billing reason is then cleared, so billing can pause it again.
5. Every store that is suspended when the migration runs is held as `unknown`, also the ones with a billing reason: nothing opens by accident. `scripts/ops/store-holds-report.sql` (read-only) lists them for a check by hand. A suspended store with no reason at all reads as held too.
6. While our hold is on, the platform's rules win over the billing ones: the merchant reads our reason and can appeal, cannot refund on their own (SUSPEND-REFUND-1), and can still pay.
7. A suspension needs a written reason on all three admin routes. Lifting it does not; a reason sent along is written to the audit log.

**Enforced by.** `apps/api/src/services/store-holds.ts` is the only writer (`tests/unit/store-opening-writers.test.ts` fails on another one); `apps/api/workers-do/store-two-holds-d1.test.ts` runs every payment path on the production runtime; `tests/unit/platform-hold.test.ts` covers every combination of the two holds.

**Cost if wrong.** Too strict: a merchant who paid stays closed until an admin looks (the alert says so). Too loose: a store we closed for abuse opens itself by paying.
