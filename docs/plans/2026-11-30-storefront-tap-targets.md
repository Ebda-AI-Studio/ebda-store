# Storefront tap targets: 44 px floor, 48 px on purchase buttons (2026-11-30)

Owner rule: tap targets at least 44 px everywhere, at least 48 px on one-handed purchase flows (add to cart, checkout, pay).
Finding (live, ameliaaurum.com product page at 500 px): 26 interactive links/buttons under 44 px tall. Platform fix, no per-store code.

## What must work

- Every shopper-facing interactive element (a, button, role=button, input, select, summary, label-for-control) has a measured hit area of at least 44 x 44 px at 390 px, in every template pack (qamar, souq, jasmine, lamma, dahab and the shared base chrome), on home, products list, categories, product page, cart, and the open mobile menu, in Arabic and English.
- Primary add-to-cart / checkout / pay buttons are at least 48 px tall.
- Small-looking controls (icon buttons, chips, footer link lists, breadcrumbs) keep their visual size; the hit area grows by padding, min-height, or an invisible `::before` extension that does not overlap a neighbour.

## Flows exercised

- Measured in a real browser (Chromium, 390 px) against the local stack (local Postgres + API + `next dev`), seeded with the five showroom stores (`scripts/dahab-demo/seed-local-hosts.sh`, `DAHAB_ALL_SHOWROOMS=1`).
- Hit area = `document.elementFromPoint` probes along the element's centre lines, so a pseudo-element extension counts only as far as it really catches taps.

## What must NOT change

- No auth, money, checkout logic, API, CSP or consent code. Presentation classes only.
- No edit to vendored foundation files; no new tokens, no raw hex. Brand stays night + gold, one type family.
- Arabic RTL (logical `start`/`end` utilities, no clipped tails). Desktop layout density (design.md baselines) unchanged.

## Exceptions (named; the guard allow-list carries the same reasons)

- Inline text link in running copy (WCAG 2.5.8 inline exception), detected structurally.
- Cookie-consent banner copy links: consent code is out of scope for this PR, listed in the allow-list with that reason.

## Done

1. Guard `tests/tap-targets/storefront-tap-targets.spec.ts` passes on all packs/pages/locales at 390 px and fails when a fix is reverted (mutation shown in the PR).
2. Runs in CI on the PR lane when storefront paths change (`tap_targets` output of `scripts/ci-affected.mjs`).
3. Before/after sheet at 390 and 1440, ar + en, per pack, in `~/Desktop/projects/_worktrees/uiux-shots/tap-44/`.
4. PR open, held for the owner's look.
