# Test proof: money and store separation

Must work: existing tests distinguish a missing write, wrong store, wrong amount or wrong refund reason from success.
Exercise: Workerd return and money RPC fixtures, store/role-filter controls, admin override arguments, and billing/checkout arithmetic.
Must not change: product code, fixtures with real data, workflows, or the ten test files in Store #1719. Local only, no push or Mac suites.
Done: list each old blind spot and the smallest regression the new assertion detects. Check the scoped diff locally; leave runtime proof pending until an authorized exact-head CI run.
