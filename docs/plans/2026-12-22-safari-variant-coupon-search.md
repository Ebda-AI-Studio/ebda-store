# Safari shopper coverage (3514)

Extend the Arabic iPhone 14 WebKit project, not its workflow. The merchant uses the existing local-only onboarding shop to add a fourth product, give it two distinct sizes/prices, and create a 10% coupon. Keep the original three products unchanged.

1. Pick the non-default size on the product page and check the name, exact price and quantity on its cart line.
2. Use the original 300 EGP product and 45 EGP delivery. Refuse an unknown code (345), apply the fixture code (315), then remove it (345). Don't submit an order.
3. Submit an Arabic word, open its matching product from the results, then go Back. Require the word and result to return; reload to check that recovery doesn't depend on a cached document.

Proof is a named hosted run and, separately, a real iPhone check. Keep this branch local; do not run a Mac suite or change the schedule. Mutation points are recorded in the handoff, not applied to product code.
