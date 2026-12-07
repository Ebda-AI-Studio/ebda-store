Ruling STOREFRONT-PAYMENT-LOGOS-1 (2026-12-07, Ahmad via controller session 923d70eb): the storefront shows real payment marks, not quiet lettered tiles. This replaces IA-03's "no third-party brand colours on the money step" for PAYMENT MARKS ONLY (toasts and every other surface keep IA-03).

Rules:

- A shopper recognises METHODS (Meeza, Fawry, InstaPay, valU, wallets, cards), so marks are keyed by method in `packages/shared/src/providers/payment-marks.ts`, extended from `logos.ts`. Paymob, Kashier and Geidea are never shown as a way to pay (a bare gateway id resolves to the "card" method).
- What is shown still comes from the store's live `/payments/config` (`deriveAcceptedPaymentBadges`), never from a static list. `/payments/config` says "card" and does not say which networks the gateway accepts, and it has no Apple Pay, so no Visa, Mastercard or Apple Pay mark is shown until the config can express them.
- Only official, unaltered files already in the repo are used, served as a byte-identical copy from the store's own host (`apps/web/public/payment-marks/`, test-pinned against the admin originals, listed in its SOURCES.md). Where no file exists the lettered tile stays; nothing is drawn or imitated. A merchant's own `provider.logo` still wins.
- One 32 px neutral plate for every mark, so a coloured logo reads on light and dark looks and any merchant colour. Fixed file dimensions: no layout shift. No CSP change (same-origin images).
- Cash on delivery stays a pictogram with its text.
- ebda-foundation owns no payment-mark rule today (checked); if one is added there later this registry follows it.

Evidence: `packages/shared/src/providers/payment-marks.test.ts` (no gateway in the registry, copies byte-identical, every served file documented, option-id resolution) and `apps/web/src/lib/accepted-payment-badges.test.ts` (badges carry method codes). Cost if wrong: a mark appears for a method that is not offered (the list still comes from the config, so this cannot happen without a config bug) or a missing official file keeps a lettered tile; one registry entry and one file fix either.
