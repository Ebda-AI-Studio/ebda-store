# Smart Layer Phase B: preview + 24 h undo (register row 527)

Ahmad, AHMAD-BATCH-1221 round 2: "Build B (preview + 24 h undo), defer C-E". This plan checks what Phase B of
`ebda-foundation/docs/superpowers/plans/2026-11-14-smart-layer-engine-and-adapters.md` (tasks B1-B8) already has on main
before any code is written. Result: the rail and the Store consumption are built; four small gaps remain.

## 1. What is already on main (evidence, read 2026-12-21 at main)

| Phase B task                                                                                          | Where                                                                                                                                                                                                  | Evidence                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| B1 argument + ownership validation                                                                    | foundation `smart-layer/exec/validate.ts`, vendored `packages/shared/src/foundation/smart-layer/exec/validate.ts`                                                                                      | rail exists                                                                                                       |
| B2 policy gate (bulk > 20, price, checkout, money, delete, customer message, irreversible -> confirm) | `exec/policy.ts` `effectivePolicy`, `BULK_THRESHOLD` 20                                                                                                                                                | rail exists                                                                                                       |
| B3 preview / apply / 24 h undo + journal                                                              | `exec/journal.ts`: `createPreviewRecord`, `applyPreview`, `applyOpenPreview`, `undoApplied`, `UNDO_WINDOW_MS` = 24 h, `PREVIEW_TTL_MS` = 1 h                                                           | etag re-preview on a stale change, compare-and-set claims (`transitionPreview`, `markUndone`, `unmarkUndone`)     |
| B4 controls (kill switches, mode, trifecta shrink)                                                    | `controls.ts`, `plan/select-tools.ts`, `labelUntrusted`                                                                                                                                                | rail exists                                                                                                       |
| B5 `runAsMerchant`                                                                                    | Store `apps/api/src/mcp/run-as-merchant.ts`                                                                                                                                                            | on main                                                                                                           |
| B6 Store tools wave 1                                                                                 | `apps/api/src/smart-layer/tools/*.tools.ts` (31 files), 36 preview-tier capabilities with an inverse, 12 more built through the `keyedTool` helper which supplies the inverse                          | `tests/unit/assistant-tools-registry.test.ts` ("every reversible or compensating write tool declares an inverse") |
| B7 apply / undo routes + cards                                                                        | `apps/api/src/routes/assistant.routes.ts` (apply at `applyPreview`, undo at `undoApplied`, confirm at `confirmApproval`), admin `PreviewCard.tsx`, `ConfirmCard.tsx`, `RecentChanges.tsx` (hours left) | `tests/unit/assistant-route-actions.test.ts`, `assistant-change-flow.test.ts`                                     |
| coverage                                                                                              | `tests/unit/assistant-coverage.test.ts`, `coverage-baseline.json` is empty: every live non-forbidden capability has a tool, is deep-link-only or is owned elsewhere                                    | shrink-only ratchet                                                                                               |
| mode                                                                                                  | `assistant-default-mode.test.ts`: a store with no saved mode reads as `act` (AI-ON-BY-DEFAULT-1)                                                                                                       |                                                                                                                   |
| retention                                                                                             | StoreDO `purgeBefore` with `RETENTION_MS` = 90 d (`packages/repo/src/do/smart-layer.ts`), longer than the 24 h undo window                                                                             |                                                                                                                   |

Register row 527 says "phases B-E not built" from a foundation-only read on 2026-12-17. Phase B is built; C-E are the DEFERRED part
(AHMAD-BATCH-1221 round 2). The registry has 61 preview-tier capability files, not 67 (57 live, 2 in-pr, 2 planned): 46 have tools,
15 are deep-link-only or owned by another plan (account.sms-consent, builder.\*, order.export, payment.card-providers,
payment.instapay-merchant, product.3d, product.import-from-photos, store.typography, storefront.testimonials-trust, ...).

## 2. What a preview shows, how undo is recorded (as built, so Ahmad can check it)

- A preview card shows the one-line summary (ar + en), a before/after row per changed field (rows copied from customer or product text are
  labelled "from untrusted content"), the affected count, the cost in credits when there is one, the undo class, and the reasons it escalated.
- A change that touches more than 20 items, any price, anything visible at checkout, money, a deletion, a customer message or an
  irreversible undo class is `confirm`, not `preview` (its own approval card). Nothing applies on a changed etag: the card is rebuilt.
- Undo = the inverse operation the tool declared, journaled with the applied row (`AppliedRecord.inverse`), tied to the etag the change left
  behind. Undo within 24 h re-previews first; if the merchant edited the item by hand since, undo shows what it WOULD do and writes nothing.
- Tenant scope: preview, applied and approval rows live in the store's own Durable Object (`storage-do.ts`), every read is keyed by
  `ctx.storeId`, and `undoApplied` also requires `rec.userId === ctx.userId`.
- Cannot be undone (`none`, `irreversible`): no inverse is journaled, `undoApplied` answers `irreversible`, and `effectivePolicy` forces `confirm`.
  No capability needs to be moved: all 61 preview-tier ones are `reversible` (53), `compensating` (6, undo through a second tool, which is
  gated again) or `none` (1, `order.export`, a file download with no tool) or `unclassified` (1, `planned.ai-finance`, not live).

## 3. The four gaps (to build, foundation first)

1. **Production-runtime proof of the window (Store, workerd + real StoreDO).** `assistant-long-names.test.ts` runs apply then undo on the real
   StoreDO, but no test pins 23 h 59 m = undone, 24 h 01 m = `expired`, or that store B cannot undo store A's applied id (rule 17 two-store
   test). New `apps/api/workers-do/assistant-undo-window.test.ts`. Fails if the window check or the store key is removed.
2. **Window vs retention drift guard.** `RETENTION_MS` (Store repo, 90 d) must stay above `UNDO_WINDOW_MS` (foundation, 24 h): one unit test that
   imports both, so a retention cut under 24 h cannot silently shorten undo. Fails when either constant is changed to break the ordering.
3. **Undo-class honesty guard (Store).** A tool whose capability says `reversible` or `compensating` must journal a non-null inverse for a
   representative call (today only "declares an `inverse` function" is checked): table-driven over all 48 tools with a fake store, fails when an
   inverse returns `null` for a normal argument set.
4. **Foundation storage contract.** `eval/storage-contract.ts` gains: `getApplied` of another store returns null, `markUndone` is claimed once
   (second claim false), `unmarkUndone` only after a claim. Foundation release, then the Store vendor bump (the usual pattern).

Not in this phase: Phase C confirm actions beyond what exists, D template writer, E full coverage of the remaining capabilities
(one DEFERRED register row, per the decision).

## 4. Ship check (browser verifier, not code)

On the QA store (mode `act`): "حط تاج عيد على كل العبايات" with at most 20 products -> preview card -> apply -> undo within the window -> journal
rows present and masked; with more than 20 -> confirm card instead. Evidence into the register row; then row 527 becomes
"Phase B VERIFIED-BY-EVIDENCE, C-E DEFERRED".

## 5. Order

fdn PR for gap 4 (+ changelog) -> Store PR for gaps 1-3 (+ bump when released). All tests run on GitHub CI, none on the Mac.
Cost if wrong: gaps 1-3 are tests only; gap 4 touches the shared contract used by Chat too, so Chat's storage must pass it before release.
