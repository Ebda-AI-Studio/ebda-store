# Add-ons stack rescue (store#1146 on main)

Date 2026-12-01. Rule M15: rescue, never mass-close. Opus wants #1146 first in the rescue lane.

## Map (no pushes)

Stack: 775 > 1125 > 1126 > 1127 > 1128 > 1146, each an ancestor of the next. #1146 head `4cb82add8` is 102 commits ahead of its merge-base `cb9cdea0a` with main (most are `Merge remote-tracking branch ...` commits) and 140 behind main (the "136" in the brief was an older count). It carries the whole stack: net diff vs the merge-base is 107 files (40 added, 67 modified), +8953 / -156.

Already on main? NO. Compared by content, not SHA: none of the 40 files the stack adds exist on main (`addon-catalog`, `addon-grant`, `addon-instapay`, `addon-renewal`, `addon-state`, `addons.service`, `addons.routes`, the admin add-ons page, the 17 add-on unit tests and `workers-do/addon-grant-d1.test.ts`). The only add-on-named files on main are `capabilities/billing.addons.capability.json` (the stack modifies it, no conflict), `capabilities/self.addon-purchase.capability.json`, `docs/rulings/RATCHET-ADDONLY-1.md` and `tests/unit/merchant-gate-copy-no-addon.test.ts`. Main commits matching "add-on" (#847 business plan has every feature, #896 renews-on copy, #1158 ratchets) are unrelated to the purchase flow. So no stack commit was squash-merged; the whole stack is still to land, and landing #1146 makes #775, #1125-#1128 redundant.

## Method

A rebase of 102 commits with 20+ merge commits would replay the same conflict many times. The net diff is what matters, so the rescue is one 3-way application of the stack's net change onto main (`git merge --squash origin/fix/addon-claim-closes-with-held-resolve` in a fresh worktree off main), keeping the commit message list of the original in the PR body. Same final tree as a clean rebase.

## Conflicts (7 files, 8 hunks)

| file                                                            | cause                                                                                                                                                                             | resolution                                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/api/src/services/billing/account.service.ts`              | main added QA-123(b) `paymentNotDueYet` (a receipt is never refused, it becomes a PAYMENT_NOT_DUE claim); the stack adds the one-open-claim-per-add-on 409 check at the same spot | keep BOTH: main's `notDue` first, then the add-on duplicate check, then the stack's cap comment |
| `apps/api/src/services/billing/subscription-billing.service.ts` | import block: main imports `paymentNotDueYet`, the stack imports add-on grant/catalog/lease/renewal                                                                               | union of both import lists                                                                      |
| `tests/unit/ai-quota-global-counts-bypass.test.ts`              | main mocks `ai-plan-gate`, the stack mocks `addon-grant.activeAddons`                                                                                                             | keep both mocks                                                                                 |
| `tests/unit/ai-refused-for-billing-suspended-store.test.ts`     | same                                                                                                                                                                              | keep both mocks                                                                                 |
| `tests/unit/jobs-map.test.ts`                                   | main counts 111 functions, the stack adds `addon-overlap-reconcile` (110 on its base)                                                                                             | 112 (main 111 + the one the stack adds), verified by running the test                           |
| `apps/admin/src/i18n/messages/ar.json`, `en.json`               | both sides added keys at the same place                                                                                                                                           | keep both key sets, valid JSON, ar/en parity checked                                            |

Every money test of the stack stays (nothing is dropped or loosened; conflicts are additive).

## Money tests runtime

The settle / claim / reversal tests are `tests/unit/*.test.ts` (node vitest with mocked Prisma-style repos) plus one D1 test, `apps/api/workers-do/addon-grant-d1.test.ts` (workerd + real D1 migrations). So the money logic is mostly NOT proven on workerd + D1 today: only the add-on grant ledger is. Rule M11 gap, recorded here; not widened in this rescue (a rebase must not change test semantics).

## Verification plan

1. Resolve, then `npx vitest run` on the add-on tests plus the 7 conflicted files and the neighbours (billing, instapay, claim, ai-quota).
2. `tsc` on api and admin; the repo's route-inventory / capability / i18n parity checks that exist as unit tests.
3. `npm run -w apps/api cf:test` (workerd) for `addon-grant-d1`, via host-lock.
4. Push as a NEW branch and a new PR only after the controller OKs; #1146 itself is not force-pushed (its money stamp is invalidated by any change; a delta review follows).

## M11 follow-up (Opus ruling 2026-12-01): the money WRITES on workerd + D1

Two new files, no product code changed:

- `apps/api/workers-do/addon-claims-d1.test.ts` (direct service calls, real platform D1): the one-open-claim-per-add-on 409 writes nothing; the claim carries the server amount, never the payer-typed one.
- `apps/api/workers-test/addon-money-d1.test.ts` (built Worker, real D1, HTTP): the receipt amount (server total with 14 percent VAT worked by hand, 9006), grant (one ledger row, one 30-day term, replay no-op), revoke (one reversal row, term ends, replay no-op), held resolve closes the claim and receipt (not_ours frees the reference, money-returned keeps it), credited refused.
  Over HTTP the quote's own waiting check answers the same 409 before `account.service` is reached, so the account.service guard is only reachable (and mutation-tested) in the workers-do file.
  Still node-only, for the D2 port batches: approve race (reviewedBy compare-and-set) and reject-vs-approve, the plan-path guard, renewal charging and notice, the crash-between-reversal-row-and-settle retry, queued terms re-placed behind a reversed one, the overlap-reconcile alert, AI-pack cap maths.
