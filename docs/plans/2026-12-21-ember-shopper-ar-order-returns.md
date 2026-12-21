# Shopper Arabic order details and returns wording

- Row 3303: render each payment method once per payment row while preserving the provider, status and amount when they convey different information. Use the storefront localized-name helper on both order layouts, with the purchased name as the Arabic fallback and no price changes.
- Row 3500: the existing Store #1595 covers bilingual COD refund copy and its regression. The live code excludes COD from gateway refunds; the shop records cash/bank refunds or may use store credit. Do not duplicate the patch in this draft.
- Verify the shopper order with component regressions in GitHub CI only; no deployment or register edits.
