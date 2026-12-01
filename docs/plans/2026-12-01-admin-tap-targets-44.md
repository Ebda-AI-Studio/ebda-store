# Admin tap targets to 44 px (rows 786 + 784), handoff

Status 2026-12-01: branch `fix/admin-tap-targets-44` pushed as-is, NO PR yet.

## Done

- `components/ui/Button.tsx`: `sm` and `icon-sm` are 44 px at every width (were 32 px); `PHONE_HIT_AREA` removed; doc comment updated.
- `components/SettingsSearch.tsx`: input `h-11` (was py-2.5, 42 px in English).
- `components/payment-events/PaymentEventsTimeline.tsx`: the toggle row is `min-h-11` (was a 24 px line).
- `components/StickySaveBar.tsx`: inner container `page-full` instead of `max-w-5xl` (the fluid page width).
- Tests updated: `tests/unit/admin-button-system.test.ts` (scale), `Button.test.tsx` (every size >= 44, no hit-area pseudo), `BalanceDescriptionButton.test.tsx`, `FactsCard.test.tsx`.
- Products filter selects already use FIELD_CLASSES (`h-11`): no change needed.

## Left

- Unit run: last run 81/82 files green, the only 2 failures were the old Button hit-area tests (rewritten here, not re-run).
- Measure before/after (headless Playwright, stubbed API; harness: `fluid-admin-measure.mjs` pattern) of orders/products filter chips, row Edit, dashboard Copy link / Hide / Open the editor: min interactive height >= 44 at 390 and 1280, EN and AR.
- 48 px on one-handed merchant flows (`merchant-flow`): not touched yet.
- Dense rows/tables grow taller with 44 px `sm` buttons: visual sheet of the main admin pages for Ahmad (M06 does not exempt this one: it changes how dense lists look).
- Open the PR (sections What / Verified / Not verified / Cost-if-wrong), CI state to the controller.
