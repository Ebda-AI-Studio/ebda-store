# PR-FALLBACK-HOSTED-1 - jobs of a pull request fall back to a hosted machine

Ruling PR-FALLBACK-HOSTED-1 - a workflow that runs on `pull_request` reads its runner from the repo variables as before, and falls back to `["ubuntu-24.04"]` when they are missing, no longer to a label of our own machine. Evidence: the repo is public since 2026-11-23, so a pull request can carry code of anyone; 35 jobs in 8 workflows had a self-hosted fallback (2026-12-08); hosted minutes are free for a public repo. Cost if wrong: if the repo becomes private and the variables are missing, these jobs spend paid minutes.

- Not changed: the variables, the required checks, the checks of pull requests from outside, and workflows that never run on `pull_request` (deploys, backups, nightly jobs).
- `first-shop-journey.yml` is the one job left; its file is being changed in PR #1390.
- Not covered: a variable that is SET to a label of our own machine. That is a setting, no test in the repo sees it.
- Enforced by `tests/unit/workflow-hosted-runners-only.test.ts` (the form) and `tests/unit/workflow-fork-code.test.ts` (no label of ours in a job of a pull request).
