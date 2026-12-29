# RETENTION-PAGES-1 - a retention run counts what it leaves behind

Status: in force (2026-12-25). Scope: the scheduled erasure and retention jobs in `apps/api/src/lib/inngest/functions/`.

## The problem

Every one of these jobs took a fixed batch and said nothing about the rest. Two things followed:

- **A failing account held a place for a month.** `soft-deleted-user-anonymize` read the first 200 rows and tried them; if a row kept
  failing it stayed at the front of the list, so the 201st account could wait a year while nothing said so.
- **A run that stopped at its limit looked finished.** `pending-erasure-sweep` took 100 stuck closures a store a day and reported
  `found / erased / failed`; the 101st was invisible. Nobody could tell "nothing is left" from "this will take a month".

## The rule

1. **One batch a run, as before.** No job erases more in a run than it always did. The sizes do not change here.
2. **What is left is counted, not dropped.** A job that reaches its limit asks the store how many are still due (a number only) and
   returns it as `waiting`. A count that cannot be read is not a zero: the run reports `unfinishedStores` instead.
3. **A run that stops at its limit says so.** `waiting` raises one alert - P1 when accounts failed or a store could not be read,
   info when the rest simply waits for the next run.
4. **A failing account never blocks the others.** `expiredDeleted` offers the accounts that never failed first, then the failed ones
   in id order - the same key its cursor pages on, because a page ordered by tries and resumed by id skips every account whose id is
   below the last one seen. An account under its retry backoff (`erasure_retry.next_at`) is not offered and not counted at all, so a
   failure holds that account back without holding back `done`. `pendingErasures` is ordered the same way (`next_at`, then the ledger
   age). A failed bookkeeping write is not a reset: the account keeps the tries its row carried, the sweep carries on to the next
   account, and the alert threshold still counts the tries it was listed with.
5. **A store that does not answer is counted, not skipped in silence.** It is asked once more with the places that are left, and
   named in the run's `unfinishedStores` if it still does not answer.
6. **A store the sweep cannot read is unfinished.** The sweep reads a store only when its accounts live on a Durable Object; any
   other route is reported in `unfinishedStores`, never as an empty page and a zero count, because a store that was never asked has
   not said that nothing is waiting.
7. **Nothing here is a new deletion.** The jobs erase exactly the classes they erased before, in the same amounts, with the same
   switches. This ruling only makes the leftovers visible.

## What it does not do

- It does not erase the whole backlog in one go. That needs a decision of Ahmad's, recorded separately, and the switch that would do
  it is not in this change.
- It does not touch the failed-message expiry: `FAILED_MESSAGE_EXPIRY_APPLY` stays off, so the daily job for failed mails and texts
  counts only.

## Where

`apps/api/src/services/pending-erasure-sweep.ts` (`PENDING_ERASURE_PAGE`, `waiting`, `unfinishedStores`),
`apps/api/src/lib/inngest/functions/data-retention.ts` (`countExpiredAccounts`, the ordering halves, the alert),
`packages/repo/src/do/customer-auth.ts` (`expiredDeleted` with `after` / `failedBefore`, `expiredDeletedCount`,
`pendingErasureCount`). Evidence: `tests/unit/soft-deleted-accounts-paging.test.ts`,
`apps/api/src/services/__tests__/pending-erasure-sweep.test.ts`, `tests/unit/jobs-blocked-retention-on-do.test.ts`.
