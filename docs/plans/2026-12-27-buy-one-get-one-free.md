# Buy one, get one free

Ahmad requested fast delivery and selected different products / the cheapest eligible item. Extend the existing automatic-promotion engine, not a second discount system.

## Behaviour

- The merchant selects eligible products/categories using existing promotion targeting.
- For every two eligible units already in the cart, the cheapest eligible unit is free. Four units grant the cheapest two, three grant the cheapest one. Unrelated goods never contribute.
- Existing dates, customer-group/first-order/minimum gates apply. Existing best-of promotion versus coupon behaviour remains; discounts do not stack.
- All units remain real order/stock lines. Existing tax, payment and refund allocation must respect the amount actually paid.
- Arabic and English merchant controls explain the rule and show the existing promotion name to shoppers.

## Safe rollout

Add a promotion-only boolean `buyOneGetOneFree`, default false, through an additive data step. Store such promotions as `type=fixed,value=0,maxDiscount=null` plus the flag. Older code therefore applies zero discount rather than making the whole eligible cart free. Do not widen the shared coupon enum or rebuild SQLite tables to relax a constraint.

Implement one pure scoped quantity/price calculator in the existing shared promotion math and consume it from API and StoreDO. Avoid per-unit arrays: quantities may be large. Existing rows retain behaviour. Reject malformed quantities/non-integer amounts safely.

## Proof

Tests cover 0/1/2/3/4 quantities, mixed prices, multiple quantities per line, product/category scope, targeting gates, best-of coupon, excluded bundle/wholesale lines, amount limits and unchanged ordinary promotions. Data-step tests use pre-existing promotion rows. Run exact-head production-runtime CI, obtain independent money review, then merge only through the official gate and verify the deployed promotion/cart flow. No local test suites.
