# Deploy order: accounts before api (Ruling DEPLOY-ORDER-1)

- **Must work:** when one push to main changes both accounts and the API, the API deploy does not start until `https://accounts.ebda.app/health` reports this sha (or a descendant). If it never does inside 18 min the API deploy FAILS with a clear error.
- **Exercised:** unit tests with injected fetch and clock; live `/health` of accounts checked to expose `commit`; the real ordering is provable only on a later push touching both.
- **Must NOT change:** each deploy workflow's concurrency group, plan job, deploy-guard verify and rollback, accounts workflow, pushes that touch only the API (the order job exits in seconds), workflow_dispatch (never waits).
- **Done:** `tests/unit/deploy-order.test.ts` green and red when the `order` job or `needs: [plan, order]` is removed; existing deploy tests green.

Design: pairs live in `scripts/ci/deploy-order.json` ("X deploys after Y"). `scripts/ci/deploy-order.mjs` reads Y's `push.paths` from its own workflow file (one definition, nothing copied) plus Y's deploy-plan verdict, then polls Y's /health. A new `order` job in `cf-api-deploy.yml` runs it; `deploy` needs it. Adding admin or orders later = one JSON entry plus an `order` job.

Operator: when the accounts deploy is red, re-run the accounts run for that sha, or `workflow_dispatch` the API deploy (it never waits). A refused API deploy pages through `notify-failure` like a failed deploy.
