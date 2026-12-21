# Plan: give `runBillingCycle` a caller (register row 3504)

Status: DESIGN ONLY, no code. Money (subscription billing, dunning, add-on renewal). Needs the Opus money review and Ahmad's yes before any build.
Date: 2026-12-21. Author: builder3 (bot draft PR, docs only).

## 1. What is actually wrong (measured on main, `origin/main` of 2026-12-21)

`runBillingCycle` (`apps/api/src/services/billing/subscription-billing.service.ts:2006`) has **no caller**. The only mention outside its own file and tests is a `pq-allow(unused-export)` comment at `:3471` that claims it is "the runtime caller", plus two doc comments (`addon-renewal.ts:10`, `docs/rulings/BILL-NOTICE-1.md`). `grep -rn runBillingCycle apps/api/src` finds no import in `cf/cron.ts`, `lib/inngest/functions/*`, `routes/admin.routes.ts` or `routes/billing.routes.ts`.

The daily job that does run is `billing-renewal-daily` (`apps/api/src/lib/inngest/functions/billing-renewal.ts`, cron `0 4 * * *`, `concurrency: 1`, one `step.run` per subscription). It **re-implements part of the cycle**: expire stale checkouts, due-day reminders, grace-ending notices, receipt reminders to the team, `renewSubscription` per due id, trial mails. It does **not** run the other half of `runBillingCycle`. These have no other caller anywhere in `apps/api/src` (checked by name; `processDeferredBillingWebhooks` is the one exception, it also runs on the `*/15` cron in `cf/cron.ts`):

| Pass inside `runBillingCycle`                         | What it does                                                         | What is silently not happening today                              |
| ----------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `resendUnsentGraceNotices` (BILL-NOTICE-3)            | re-sends grace notices claimed by a run that died before sending     | a grace/suspension notice lost to a crash is never re-sent        |
| `sweepFreeMonthGrants` (FOUNDING-1)                   | applies pending free months, re-creates lost ones                    | a granted free month is not applied; due dates are wrong          |
| `reconcilePlanTiers`                                  | makes the store's plan tier match its subscription                   | tier drift stays                                                  |
| `sweepStuckCharges` (P10-2)                           | settles charges whose gateway answer never arrived, on evidence only | a card charge stuck `pending` stays pending, never enters dunning |
| `reconcileGatewayReversals` (#837 / MONEY-REVERSAL-1) | books refunds and chargebacks made outside Ebda                      | an out-of-band reversal is never booked                           |
| `renewDueAddons` (`addon-renewal.ts`)                 | renews paid add-ons                                                  | add-ons never renew                                               |

Production today is `BILLING_PROVIDER=none` (InstaPay only, Rulings EBDA-FUNNEL-17 / BILLING-NONE-1), so the gateway-reading passes (stuck charges, reversals) are no-ops against a gateway. The ones that bite today are free-month grants, add-on renewal, grace-notice resend and tier reconcile. The gateway passes become live the day Kashier is switched on, which is why the caller must exist and be proven before then.

Decision needed from Ahmad is only the rollout (section 6). The design below is what the reviewer should challenge.

## 2. Who calls it

**One caller: `billing-renewal-daily`, which stays the only owner of the daily billing tick.** It runs on Cloudflare through the jobs layer (cron `0 4 * * *` -> `runScheduledJobs` -> a Workflow run; `jobs-map.ts` group `7-money`, kind `workflow`, trigger `cron`). That already gives it: a stable event id per tick (`cron-billing-renewal-daily-<tickKey>`, so a double-delivered trigger starts one instance), `concurrency: 1`, per-step retry, the write-freeze park (CF-JOBS-2) and `store-gone` handling.

Two ways to wire it, one recommended:

- **Recommended: extract, do not call whole.** Split the passes out of `runBillingCycle` into one exported `runBillingSweeps(now, provider, mode)` in the same service file; `runBillingCycle` calls it (so there is ONE definition of the pass list and its order). **Reviewer change 1: `processDeferredBillingWebhooks` is NOT in `runBillingSweeps`.** The `*/15` cron in `cf/cron.ts` owns it; in the daily step it would run beside that cron (the job's `concurrency: 1` is per job, not across jobs). `runBillingCycle` keeps calling it itself, between the grants and the tier pass as today, so its operator re-run is unchanged. `runBillingSweeps` holds exactly the six passes in the table above (grace-notice resend, free-month grants, tier reconcile, stuck-charge sweep, gateway reversals, add-on renewal) and `runBillingCycle` calls them in the same order with the deferred-webhook pass in its current place. The workflow gets one new step, `step.run('billing-sweeps', ...)`, placed **after `resolve-now` and before `find-due`** (the order inside `runBillingCycle` is load-bearing: P10-2(e) says the stuck sweep runs before `sweepFreeMonthGrants`, and every pass runs before the due list is read, because a granted month, a stuck charge given up, or a reversal moves who is due today).
- Not recommended: replace the job body with one `runBillingCycle()` step. It would double the reminder/renewal work the job already does and lose the one-step-per-subscription retry isolation, for no gain.

`runBillingCycle` itself then has a real use: the operator re-run for one store (`only: { subscriptionIds }` already exists). Add it as `POST /admin/billing/run-cycle` (super-admin, step-up) only if the reviewer wants an operator button; it is not needed for correctness and is out of scope for the first build.

Not a DO alarm: the cycle is platform-wide money across stores, not per-store state. StoreSchedule alarms are for per-store jobs. A single daily platform job with a lease is the right shape.

## 3. Idempotency, per store, per period

The cycle must be safe to run twice, to retry mid-way and to overlap a late tick. What already guarantees it, and what this plan adds:

- **Charge:** `renewalKey(subId, periodEnd, attempt)` = `sub:<id>:<periodEnd ISO>` (retries `:retry<n>`) is claimed in `billing_events` (`claimEvent`) **before** the gateway is called; a second run finds the key taken and skips. One subscription, one period, one attempt number = at most one gateway call. Unchanged.
- **Add-ons:** `addon-renewal.ts` keys on the add-on's own period the same way (verify in the build that its claim key includes the period end; if it does not, that is a defect to fix first).
- **Notices:** `billing_reminders` is claimed per (subscription, due date, kind); the resend uses `notice_lease_until` and `notice_attempts` (BILL-NOTICE-3). Unchanged.
- **The tick:** the Workflow instance id is the stable cron event id, so a double-delivered trigger is one run. `concurrency: 1` stops two ticks overlapping.
- **New:** a per-day run record so an operator (and the shadow mode below) can see what each pass did without reading logs: one row in the platform D1 table `billing_cycle_runs (day TEXT, mode TEXT, started_at, finished_at, summary_json, PRIMARY KEY (day, mode))`, written with `INSERT OR IGNORE` at the start (the key is day + mode: a second tick the same Cairo day cannot start a second run in the SAME mode, and a same-day flip from shadow to live writes its own second row; a retry of the SAME instance resumes). It is the only durable place for shadow output. Expand-only migration (D07-021). The summary is the `CycleSummary` plus per-pass counts and error counts; no card data, no PII, store ids only.
- **Money in the summary** is integer piasters (D05-025). Nothing in this change computes a price: the amount charged is still `chargeFor()` (plan price + the platform VAT setting), server-recomputed at claim time. This plan adds no amount arithmetic.

Per store per period is therefore already enforced at the charge claim; the new run record is observability and a day-level guard, not the money guard. The reviewer should confirm this split.

## 4. A failed charge: record, clamp, alert; never abort (M13)

Rules the build must keep or add, each with its test (section 7):

1. **Never abort the cycle on one store.** The per-subscription loop is already `try/catch` per id (`errors++`, `logger.error`); the workflow step is per subscription. Add the same wrapper around each new pass (all six already `.catch` into a log line in `runBillingCycle`; keep that, but also count the error into the run summary and raise one P1 per run, not one per failure).
2. **A declined or timed-out card charge is a fact, not an exception.** It is recorded as a `billing_events` row (`failed`, with the reason), the subscription goes `past_due`, `dunningAttempts` increments and `nextRetryAt` is set from `DUNNING_RETRY_DAYS = [3, 7]` (`MAX_DUNNING_ATTEMPTS = 3`). Retries use `:retry<n>` keys, so a retry is a NEW key by design and is only taken after the stuck sweep has proven the previous attempt really failed (P10-2(a): a lost answer is never retried blind, because that is a second charge).
3. **An external money fact is never rejected.** If a gateway reports an amount that differs from what we asked (AMOUNT_MISMATCH), a refund we did not start, or a chargeback: record it as reported, clamp what we derive from it (a refund total never above what was paid; a negative or fractional amount never stored), hold the row for review, alert. Do not throw out of the cycle and do not drop the event (M13; `handleBillingWebhook` and `reconcileGatewayReversals` already follow this; the build only adds the test that the cycle path does too).
4. **Alerts:** one P1 per run for any pass that errored or for stuck charges it could not decide (already `sweepStuckCharges`'s contract), one P2 when the dunning ladder is exhausted (card suspension / downgrade) and a SEPARATE P2 with its own reason name (`instapay_grace_ended`) when an InstaPay store's grace ends, so the two are never confused in the alert title or counts, one P3 daily summary line. All through `sendAlert` (its title throttle applies); no store data beyond ids in the alert.
5. **InstaPay stores are never charged** by the provider; a missed InstaPay payment is a state transition (past_due -> grace -> lapse), not a charge. The cycle must not call the gateway for them (already the case in `renewSubscriptionInner`; keep the test).

## 5. Plan caps and dunning

- Dunning keeps the store's **current plan and its caps** while `past_due` and in grace (no feature is taken away before the ladder ends). When the ladder or the InstaPay grace ends, `lapseManualSubscription` / the cancel path drops the subscription to free and `reconcilePlanTiers` makes the stored tier match.
- From that moment the PLAN-CAPS-1216 limits are the **free plan's**. Caps are checked on the next write; **nothing is deleted** by a downgrade (data stays, the store can read and export; new writes over the free cap are refused with the existing cap error). The cycle must not call any cap-enforcement or purge code; it only moves subscription state.
- Order matters and is the reason the sweeps run first: `reconcilePlanTiers` and `sweepStuckCharges` before the due list, so a store whose charge actually succeeded (late webhook, stuck sweep) is not downgraded or double-charged by the same run.
- AI spend: a billing-suspended store gets none (MONEY-LAPSE-1); unchanged, the cycle only sets the status that rule reads.
- A **child store** is never charged on its own (EBDA-FUNNEL-18; `isBillableStoreId` fails closed) and a comped / granted plan is never charged. Both stay as is and get a cycle-level test.

## 6. Rollout: shadow first (needs Ahmad's yes)

New wrangler var `BILLING_SWEEPS_MODE`: `off` | `shadow` | `live`. **Default after the build merges: `shadow`.** Changing the var is a PR plus the normal deploy (never a dashboard edit), per the SEARCH_SEMANTIC_ENABLED precedent in `wrangler.jsonc`.

- **`off`:** the new step returns immediately (today's behaviour).
- **`shadow`:** each pass runs in **read-only** mode and reports what it WOULD do: counts and ids of free-month grants to apply, add-ons due, notices to resend, stuck charges it would settle or give up, reversals it would book, tier drift it would fix. **Reviewer change 2: shadow stops before ANY marker, notice, cache clear, provider call or alert, except the single P3 summary line.** Concretely, `dryRun` returns before: any `claimNotice` / Redis `addon-notice:*` sentinel (a sentinel written without a send would make the first live run charge an add-on with no consent notice ever delivered), any notice-state-dependent write, `runBillingEffects` (mail, bell), any cache-layer drop (the ADDON-SS-3 lapsed-store drop), any `sendAlert` other than the one summary, any provider call, and any D1/DO write other than its own `billing_cycle_runs` row. The result lands in `billing_cycle_runs.summary_json` and one P3 alert line ("shadow: N add-ons due, M grants, ..."). Implementation note: the passes are read-then-write today; each gets a `dryRun` flag checked BEFORE the first side effect of any kind, not before the first DB write.
- **`live`:** the passes run as in `runBillingCycle`.

Promotion: shadow for **at least 3 consecutive daily runs AND every one of the six passes showing at least one non-zero "would do" in some run**; a pass that has only ever reported zero is not proven, so either seed a case on staging/Amelia (never production) until it reports non-zero, or keep shadowing until it has been seen doing something. The summary is read by a person (Ahmad or the Opus reviewer) against the real subscription list, no pass reporting errors, and the "would do" counts explained row by row for the first run. Then a one-line PR flips the var to `live`; that PR carries the `deploy-change` label (money path). Rollback is flipping it back to `shadow`/`off`; the passes are idempotent so a flip back loses nothing.

- With `BILLING_PROVIDER=none` the card passes (`sweepStuckCharges`, `reconcileGatewayReversals`) make no gateway call even in `live`; turning Kashier on later is a separate rollout with its own shadow week, **not** part of this change.

Cost if wrong (stated for the reviewer): in shadow, none (read-only). In live, the worst case is a wrong add-on renewal or free-month grant on an InstaPay-only store (a few stores, money recorded as events, reversible by a refund event); the card-charge risk is zero until Kashier is on. A bug that double-charges is blocked by the claim-before-call key and the stuck-sweep-first order, both pinned by tests below.

## 7. Tests that must exist, and would fail without the change

All on the production runtime (workerd + D1; rule M11), money as integer piasters, store scope through the one query layer. Each is written to **fail when the thing it guards is removed**.

1. **`billing-sweeps-have-a-caller` (unit, structural):** the registered `billing-renewal-daily` job calls `runBillingSweeps` (or `runBillingCycle`), before `findDueSubscriptionIds`. Fails today (no caller) and fails if the step is deleted or moved after the due list. Also a guard that every exported pass named in `runBillingCycle` is reachable from a registered job, so a seventh pass added later cannot be orphaned again. This is the test that would have caught row 3504.
2. **Pass order:** a recorded-call test asserting the order stuck-sweep -> free-month grants -> due list; fails if reordered (P10-2(e)).
3. **Idempotency, two runs:** run the cycle twice on the same tick with a due card subscription, a due add-on and a pending free month: exactly one `billing_events` charge row, one add-on renewal, one grant; the second run changes nothing. Fails if the claim-before-call key is removed.
4. **Kill mid-cycle:** kill after the claim and before the gateway answer; the next cycle runs the stuck sweep first and does **not** issue a `:retry1` charge until the sweep has evidence (`not_found_at_gateway`). Fails if the retry is taken blind (the double-charge case).
5. **Failed charge = recorded, dunning, alert, cycle continues:** a stub provider that declines for store A and succeeds for store B: A is `past_due` with `dunningAttempts=1` and `nextRetryAt = now + 3 days`, B is charged, the run summary shows `errors` or `failed` for A only, one alert is sent. Fails if the exception escapes the loop (B not charged).
6. **M13, external money fact:** a gateway amount that differs, and a reversal larger than the charge: the event is recorded, the derived refund total is clamped to what was paid, the row is held, the cycle completes. Fails if either is thrown or dropped.
7. **Dunning ladder end:** after attempt 3 the subscription lapses to free, `reconcilePlanTiers` makes the tier match, the free-plan cap applies on the next write, and **no data is deleted** (row counts before and after equal). Fails if the cycle starts purging, or leaves the tier stale.
8. **InstaPay never hits the gateway:** an InstaPay subscription due today makes zero provider calls (provider spy) and moves to past_due then grace.
9. **Comped, child store, granted plan are never charged** (each its own case).
10. **Two-store isolation:** the cycle run for store A's due subscription never reads or writes store B's rows (the two-store test fails if the scope is removed; rule D09-033).
11. **Shadow mode has no side effect at all:** with `BILLING_SWEEPS_MODE=shadow` and a seeded due add-on, a pending grace notice, a stuck charge and a reversal, snapshot the platform D1, the StoreDO tables **and the Redis keys (`addon-notice:*` and every other key)** before and after: identical except the `billing_cycle_runs` row; **spies assert zero mail, zero bell, zero cache purge/drop, zero provider calls, and exactly one alert (the P3 summary)**. Fails if any pass claims a notice, sends, drops a cache or alerts under `dryRun`. With `off` the step does nothing.
12. **Run record:** a second tick the same day in the same mode does not start a second run (`(day, mode)` key); a shadow-then-live flip the same day writes a second row; a retry of the same instance resumes.
13. **Race (reviewer change 3):** a late gateway webhook for a charge and `sweepStuckCharges` / `reconcileGatewayReversals` working on the SAME charge, run interleaved in both orders (webhook first, sweep first, and truly concurrent against the same D1): the charge ends with **exactly one settlement row and, for a reversal, exactly one reversal row**. The webhook refund key `refund:<charge>:<n>` and the sweep's `oob-reversal:<provider>:<ref>` are different key spaces, so the test must show the linking (the code at about `subscription-billing.service.ts:3227` and `:3322`) holds under the race. Not reachable while `BILLING_PROVIDER=none`, but **required before Kashier is turned on** and before `live` for the gateway passes. Fails if either order double-settles or double-books.
14. **Deferred webhooks stay out:** a structural test that `runBillingSweeps` does not call `processDeferredBillingWebhooks` while `runBillingCycle` still does (reviewer change 1).
15. **Config pin:** `wrangler.jsonc` has `BILLING_SWEEPS_MODE: "shadow"` after the build, and a test fails if it is `live` without the matching ruling file (so a quiet flip cannot ship).

## 8. Out of scope (named so nobody assumes them)

- Turning Kashier on, card billing, any price or VAT change.
- An operator "run the cycle now" endpoint (section 2, optional).
- Backfilling subscriptions that already drifted (P10-2 "not done" list stays).
- Per-store DO alarms for billing.
- Any change to `renewSubscription`'s charge logic: this plan only adds a caller and read-only mode.

## 9. Decisions taken (Opus review of 2026-12-21, applied)

1. Extract `runBillingSweeps` (six passes, no deferred-webhook pass) and have `runBillingCycle` call it: yes.
2. `billing_cycle_runs` keyed by (day, mode): yes; the only durable place for shadow output.
3. Go live only when every pass has shown at least one non-zero "would do" (seed on staging/Amelia otherwise), after at least 3 daily runs.
4. Dunning-exhausted P2: yes, with the InstaPay grace end as its own reason (`instapay_grace_ended`).
5. Shadow has no side effect beyond its run row and one P3 summary (section 6, test 11); the gateway race test (14) is required before Kashier.

(Note on numbering: tests 14 and 15 were added after 13, the config pin; the order in section 7 is by topic, not by number.)
