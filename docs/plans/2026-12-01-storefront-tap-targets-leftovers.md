# Storefront tap targets, leftovers after PR 1 (2026-12-01)

Rule 28: tap targets at least 44 px everywhere. PR #1227 fixed most of the storefront; a measurement of the LIVE store after that deploy found three leftovers that the guard (`tests/tap-targets/`) did not see.

## Findings (live store, headless Chromium)

1. Product page, 390 px: "Ask or share on WhatsApp" `a[data-testid=wa-me-product]` 358x38 (`WaLink` in `templates/shared/WaMeButtons.tsx`, `py-2` + `text-sm`, no height floor).
2. Product page, 390 px: "Add all to cart" `button` 124x38 (`components/FrequentlyBoughtTogether.tsx`, `py-2` + `text-sm`, no height floor).
3. Footer links, a mouse desktop (1280 px): 28 px tall. `globals.css` sets `[data-zone='footer'] a { min-block-size: 28px }` and raises it to 44 px only under `@media (pointer: coarse)`. The `min-h-11` classes on the links lose to that rule (a `min-block-size` in a more specific selector overrides the `min-height` utility).

## Why the guard missed them

- The seeded showrooms have no WhatsApp number, no curated cross-sell and no contact details, so the product-page buttons and the footer contact column never rendered.
- The 1280 contexts were created with `hasTouch: true`, which Chromium reports as `pointer: coarse`: the desktop footer was measured with the phone rule.
- A page that returns an error status was still measured (an error page has three links).

## What must work

- The three controls measure at least 44 px at 390 px (touch) and 1280 px (mouse), ar and en, on every pack.
- The guard FAILS on main's code with these three offenders listed, passes on the fix, and fails (not skips) when a fixture control is missing or a page does not render.

## What must NOT change

- No vendored foundation file, no new token or colour, no new module or client JS (web Worker bundle headroom is small), no workflow file.
- Visual density of the phone layout (the 44 px footer rule already applies there).

## Approach (same mechanisms as PR 1)

- Height floors by utility classes (`min-h-11`), the measured hit area stays the proof.
- Footer: one rule, 44 px at every pointer (the coarse-pointer split was the gap); footer links that are visually 28 px rows become 44 px rows on desktop.
- Guard: 1280 measured with a mouse (no touch emulation); local-only SQL fixtures (`scripts/tap-targets/seed-fixtures.sql`, run by `seed-local-hosts.sh`, which refuses any non-local database); presence asserts for the fixture controls; an HTTP status assert on every page.

## Done

Guard RED on main with the three offenders, GREEN on the fix; contact sheet (390 product block and 1280 footer, ar + en, two templates) for the owner; PR body mirrors PR 1.
