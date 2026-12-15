# GW-VERIFIED-1

> Section: payment and shipping providers (2026-12-07, #1332, content of #893)

**Ruling GW-VERIFIED-1: a provider with an API counts as verified only with a recorded full run (date AND the run's record).**
A date alone is a claim. Kashier's run of 2026-10-08 has no record file, so Kashier goes back to unverified.

What changes for a store that uses Kashier: the payment settings card shows the "New connection" line, and Ebda Store's operators
are alerted on the store's first real payment and on failed operations. What does NOT change: Kashier stays on where it is on,
shoppers keep seeing it at checkout, and switching it on needs the same passing connection test as before. Neither checkout nor
the enable step reads `verified` (`provider-gate.ts`; `tests/unit/checkout-offerable.test.ts`).

Way back: run `scripts/provider-sandbox-check.mjs kashier`, commit its record and put the date and the file into
`verification.evidence`; or a super admin confirms the provider from real traffic. Cost if wrong: one honest line too many on a
provider that works.
