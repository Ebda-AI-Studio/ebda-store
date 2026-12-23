# Page-builder AI: create a page, fill what you add (register row 511, FEATURES-BIG)

## Re-check against main (2026-12-21, origin/main)

Row 511's old text says add/move/remove block, setRef, viewport fixes and store context are "not on main". They are: `packages/shared/src/builder/ai-patch.ts` has `addBlock`, `moveBlock`, `removeBlock`, `setRef`, `setViewportSetting`, `setViewportHidden`, `setTheme`, `OVERWRITE_PROTECTED`, and the admin `AiPatchPane` renders them (AIPATCH-2 ruling, store#924). What is still missing is exactly the two things the ruling lists as "Not built": (1) creating a whole new page, (2) filling a section or block added in the same request (the model cannot know the new id). The real-model run on Amelia is not recorded and cannot be done by a builder.

## What must work

1. **Same-request fill.** In one patch, an `addSection` / `addBlock` followed by ops on the new section or block: a patch id may be `"$n"` = the section (or, in `blockId`, the block) the n-th op (1-based) added. An unresolved `$n` (op n rejected, not an add, or later) is `NOT_FOUND`, never guessed. NEVER-OVERWRITE-1 still applies to the new section (starter values are fill-only; a preset value is a starter value).
2. **Create a page.** A merchant can ask the AI for a new custom (CMS) page. `POST /stores/:storeId/ai/builder-create-page` returns a PROPOSAL (slug, EN+AR title, EN+AR blocks); nothing is saved. The merchant applies it with a new create-only route `POST /stores/:storeId/pages` that saves it as an UNPUBLISHED draft. Publishing stays the merchant's own act.

## Flows exercised

- patch with `addSection` then `setSectionSetting` on `$1`; `addBlock` then `setBlockSetting` on the block `$n`; a dangling `$n`.
- `POST /stores/:id/pages` create-only: 201 draft; same slug again 409 `PAGE_EXISTS` with the first page untouched; a protected standard slug refused; invalid slug 400; two stores with the same slug are independent; store B's admin on store A's route is 403.
- the AI proposal's vetting (pure `vetAiPageDraft`): slug normalised and made unique against the store's existing slugs (never overwrites), protected slug moved to a free one, markup in any text rejected, buttons only to internal paths, size caps.

## Must NOT change

Fill-only enforcement, the 12-op cap, `setRef` allow-list, existing `builder-patch` answers for patches without `$n`, the CMS page editor and its PUT upsert, publish flow, plan caps and the AI quota (the create-page ask uses the same `assertAiQuota` + budget as `builder-patch`).

## Done =

Failing-first tests, then green: shared `ai-patch` `$n` cases (unit), `vetAiPageDraft` (unit), workerd `apps/api/workers-test/pages-create.test.ts` (create-only route, two-store, conflict). A mutation check on each. The model call itself is NOT run (no model in CI): the proposal route is covered up to the model boundary only, and the real-model run on Amelia stays an open item on row 511.

## Decisions taken while planning

- A page is a CMS page (`store_pages`), not a builder `pageKey`: the visual builder's pages are the fixed kinds (home, product, collection, cart); a new custom page is a CMS page whose blocks are heading / paragraph / bullets / numbered / button. No image block (the model never invents an image URL).
- Default taken: the draft is unpublished (`isPublished:false`); cost if wrong: one click to publish.
- Apply is a plain create-only route, not a second AI call, so the merchant's reviewed text is exactly what is saved.
