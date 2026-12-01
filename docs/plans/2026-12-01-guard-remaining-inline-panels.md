# Guard the remaining inline panels

Follows #1261 (discovery check). The check listed 14 panels as FOUND; this closes them so the FOUND list is empty.

## Guarded (9 files)

affiliates (invite and payout modals), newsletter compose, MassEditModal, NewReturnModal, reviews reply, staff invite, FontsCard (add and upload), ManualPaymentForm, users/[id] edit page.

- MassEditModal and NewReturnModal reset their fields in an open-effect after the first open render, so the guard arms only after that reset (otherwise the snapshot would be last session's values).
- ManualPaymentForm: the period fields auto-fill from a suggestion, so they only count once the operator chose to edit the period.
- users/[id]: the baseline key is the server copy (id, role, status, names, email), so a saved edit is clean again.

## Exempt, with reasons in the test (5 triaged)

content new-page slug, bank-reconciliation match, provider-activation reject note, tax-verification reason, AssistantModeCard confirm: one short field or a confirm, submit or cancel.

## Done means

`FOUND` in `inline-panels-discovery.test.ts` is empty; removing any one guard turns the test red.
