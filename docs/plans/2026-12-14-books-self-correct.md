# Books that repair themselves (BOOKS-SELF-CORRECT-1)

Status, 2026-12-22: step 1 is built and switched OFF for every store (BOOKS-REPAIR-STEP1-1222); steps 2 to 4 are plan only. Register rows 3217, 3213, 3301, 3361.

Step 1 as built, where it differs from the text below:

- The waiting rows are in `books_outbox`, filled by database triggers (`packages/cf-schema/migrations/store/0018_books_outbox_triggers.sql`) and posted by the store's alarm (`packages/repo/src/do/books-outbox.ts`). A posted row is deleted, not stamped `done_at`, so the table stays small.
- The switch is the store's own flag `do_flags.books_self_correct`; no row means off. `POST /admin/accounting/books-self-correct {storeId, on}` (super admin) turns it. On posts no history. Off drops what waits. The queued jobs and the hourly repair go on in both states.
- A courier statement needs no row: its import posts in its own section.
- A refund of a sale that was never booked posts nothing (decision B2 is step 2).
- An entry that failed three times is named once a day by the hourly job (`books.outbox.stuck`); only a delivered alert counts.
- The hourly job also looks up the plan feature `accounting.basic`; without it the store's alarm posts nothing. The hourly sale repair goes on without asking the plan, as before, so no sale is missing when the plan comes back (`docs/runbooks/books-self-correct.md`, "While a store is on").
- Checks before switching a store on, and the undo: `docs/runbooks/books-self-correct.md`.
- Not covered: a database fault inside the trigger other than a refused row (a full disk, for example) fails the money write too, as it would without the trigger.

Ahmad, 2026-12-08, verbatim: "And the books i need a permanent fix to all boxes so nothing needs repearing again" ("boxes" read as "books"). Also yes to B1 to B4 (BOOKS-B1-B4): automatic corrections after he has seen the report; a refund for a sale from before the books began; late entries carry the real date; affiliate payouts later.

Note on sources: the first plan (planner67, reviewed by the controller and the advisor, file `140164e1-...-books-plan.md`) was not found on disk. This plan is rebuilt from the register rows, the ruling and the code on main (fae8a31868). Its step numbering (C1 C2 C8 first) could not be reproduced; reconcile with that file if it turns up before step 1 starts.

## What is true on main today

- A money fact (a payment marked paid, a refund or return completed, a courier receipt) and its journal entry are TWO steps with a job event between them (`order/created`, `order/refunded` through Inngest). If the event is lost, cancelled with the response, or the job fails, the books lag.
- Detection and repair that exist: nightly `accounting-daily-close` (trial balance, courier-receipt repost and parked-receipt sweep, refund over-charge sweep); the daily reconcile counts `refundMissing`, `refundExcess`, `refundLoyaltyMissing`, stale sale journals; the hourly `order-created-stuck-sweep` repairs missing SALE journals and COD receipts, only 72 h back (`JOURNAL_REPAIR_MAX_AGE_HOURS`), and does not repair refunds.
- Refunds that failed to book are only COUNTED and alerted; since #1447 the merchant also sees "refunds not in your books yet".
- A refund entry that is too HIGH has no correction; it is only counted (`refundExcess`).
- The permanent repair is two manual super-admin routes: `POST /admin/accounting/sale-journal-backfill` and `POST /admin/accounting/refund-journal-repair` (dry run by default, idempotent, one store per real run). Amelia was repaired by hand on 2026-12-08 (JE-2026-000100..103).

## Goal

For every store with accounting on: no paid order without its sale entry, no completed refund without its refund entry, no entry larger than the money fact behind it, with no person running a tool. A wrong or missing entry is found and fixed by the system, recorded, and reported.

## What must NOT change

Money is integer piasters. The server computes every amount. The journal ops stay the only writers (`journalSale`, `journalRefund`, `journalPartialReturn`, `journalAmountOnlyRefund`, `postEntry`, `reverseEntry`), each idempotent on its source key. Nothing is ever edited or deleted: a correction is a reversing entry plus a new one, dated as the books rule says. A payment, a refund or a customer is never blocked because bookkeeping failed (rule 19: record, clamp, alert). Tenant scope stays in the one query layer. Migrations are expand-only. Tests run on workerd + D1 (StoreDO).

## The three switches (one per store, default off, Amelia first)

`books_self_correct` = `off` | `missing` | `corrections`.

- `off`: today's behaviour.
- `missing`: the system posts what is missing (sales, refunds, courier receipts).
- `corrections`: also posts corrections for too-high entries. Only after Ahmad has read the report for that store (B1). Never fleet-wide in one step.
  The global default stays `off` until step 3 is proven on Amelia. Turning a level up is a config write, reversible; turning it down stops the next run, nothing is undone.

## Steps (each its own PR, its own money review, in this order)

**Step 0 - measure, no code in production.** Count the stores with accounting on and real history (orders paid, refunds completed) from the platform directory plus a read-only DO count per store. Result decides budgets (stores per run, rows per run) and whether the nightly job can carry it. Output: a number in the PR, not a guess. (Register note: "count the stores with accounting on and real history".)

**Step 1 - close the gap between the money fact and its entry (the C-steps of the first plan, first and alone).**

- Add an expand-only outbox table inside the StoreDO schema: `books_outbox(id, store_id, kind, ref_id, key, created_at, due_at, done_at, attempts, last_code)`; `kind` is `sale | refund | return | courier_receipt`.
- Each money-fact writer inserts its outbox row in the SAME section (`transactionSync`) as the fact. No row is written when the store's switch is `off`.
- The StoreDO alarm drains the outbox: it calls the existing journal op for the row, keyed idempotently, marks `done_at`, re-arms itself only while rows are open. The Inngest events stay as they are (belt and braces); whichever runs first wins, the other finds the key and writes nothing.
- A failing post leaves the row open with `attempts` and `last_code`, raises one alert per row per day (rule 19), never throws into the payment path.

**Step 2 - post what is missing, everywhere, without a window.** One function `planBooksRepair(store)` returns the list of missing sale, refund and courier-receipt entries with the exact keys; the hourly sweep, the nightly close and BOTH manual tools call it (#1447 already made the refund tool's dry run and real run one path; this extends the same idea to sales and removes the 72 h limit, bounded per run by a budget and a cursor). A run in `missing` mode posts; `off` only reports. Late entries carry the real business date, not today (B3). A refund for a sale from before the books began is booked as an opening adjustment, never as a correction (B2).

**Step 3 - the report.** The nightly close writes, per store, what step 2 would post and what step 4 would correct, with keys and amounts, in a `books_repair_report` row and one digest alert. Ahmad reads the report for Amelia, then for each store before its `corrections` switch moves. This is the "post what is missing first, corrections only after the report was read" split.

**Step 4 - corrections for too-high entries.** For `refundExcess`, reverse the entry (`reverseEntry`) and post it again at the clamped amount from the money fact (`refundJournalHeadroom`), in one section, with the original kept and linked. Clamp, record, alert; never abort a write. Only in `corrections` mode. Affiliate payout entries are out of scope until their own step (B4).

**Step 5 - retire nothing yet.** After steps 1 to 4 run clean (see "When the tools could go"), propose the removal as its own PR, only with Ahmad's explicit OK.

## The three workerd proofs (all on real workerd + StoreDO, none on a look-alike)

The register's gate: later steps (2 to 4) wait until all three pass on main.

1. **Triggers fire on every path.** One table-driven test lists every path that makes a money fact and asserts the outbox row exists in the same section and, after the alarm runs, the journal entry exists with no Inngest event delivered: COD marked paid, COD paid by courier statement, gateway webhook (paid), InstaPay confirmed, admin/phone order paid, refund by the dialog (cash, bank, store credit, original), a partial return, a whole-order return, a courier receipt. It fails when any one path's outbox write is removed (mutation: delete the insert from one writer, the test names that path).
2. **A broken trigger never stops a payment.** Inject a throwing outbox write and a throwing journal post. The payment or refund still commits, the money fact is intact, the failure is recorded on the row, one alert is raised, and a later alarm or the sweep books it once the injection is lifted (no double entry). Fails if the writer lets the exception reach the payment path.
3. **An early alarm is cheap and safe.** The alarm firing with an empty outbox, or before a row is due, writes nothing and reads a bounded number of rows (asserted by counting rows read, with a ceiling); it re-arms at most once. An alarm racing the hourly sweep or the Inngest job for the same key produces exactly one entry. Fails if the alarm scans the ledger or double-posts.

## What "remove the two manual repair tools" removes, and when

It removes ONLY these, and only after Ahmad's explicit OK (constitution 14: a feature Ahmad built is never killed without him):

- the routes `POST /admin/accounting/sale-journal-backfill` and `POST /admin/accounting/refund-journal-repair` in `apps/api/src/routes/admin-ci.routes.ts`;
- `apps/api/src/lib/accounting/sale-journal-backfill.ts` and `refund-journal-repair.ts` (and `refund-replay.ts` only if nothing else imports it);
- the capability files `capabilities/platform.sale-journal-backfill.capability.json` and `capabilities/platform.refund-journal-repair.capability.json`;
- their tests (`apps/api/workers-do/refund-journal-repair.test.ts`, `tests/unit/sale-journal-backfill.test.ts`) and the ops notes that name them.

It does NOT remove: the money ops they call, the detectors (`countRefundJournalMissing`, `countRefundJournalExcess`, `refundLoyaltyMissing`), the alerts, `planBooksRepair`, or the report.

Until then the tools STAY and keep working. From step 2 they call `planBooksRepair`, so they can never disagree with the automatic path. Removal is not in any of steps 1 to 4 and is never in the same PR as them.

When the tools could go (all must hold, measured, not assumed): `corrections` is live on every store with accounting on; 14 consecutive nightly closes with `refundMissing`, stale-sale, `refundExcess` and unapplied-receipt counts at 0 on every store; a fleet-wide dry run of both tools lists 0 candidates on each of those 14 days; no tool run by a person in the last 30 days (audit log). If any fails, the tools stay.

## The question for Ahmad (separate from approving this plan)

Do you want the two manual repair routes removed once the self-correct path has run clean on every store for 14 nightly closes, or kept for good as a super-admin safety net?

## Risks and cost if wrong

- Outbox + alarm adds a write per money fact and one alarm per store with open rows: bounded, proven by proof 3. If wrong: extra rows, no wrong money.
- A correction posting the wrong amount: bounded by `corrections` being off until the report was read per store, the reversing entry keeping the original, and the clamp to the money fact. If wrong: a reversing pair plus a new entry to review, never a lost entry.
- A store with accounting off is never touched. A store that turns accounting on never back-posts history it did not have (B2).
- Rollback per step: set the store switch to `off`; the outbox stops being written and drained; entries already posted stay (they are correct by construction).

## Evidence each step must bring

A test that fails on the old code (mutation shown), the workerd proofs above on main, `blast-radius` over the journal ops and the outbox name, a live check on Amelia (commit = main tip, the report read, the nightly counts at 0), and what could NOT be verified.

## PR slicing

PR A: step 0 count + this plan approved. PR B: step 1 + the three proofs. PR C: step 2. PR D: step 3. PR E: step 4. PR F (only with Ahmad's OK): removal. Each is small enough for one independent money review.
