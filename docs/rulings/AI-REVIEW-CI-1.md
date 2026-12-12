# AI-REVIEW-CI-1: risky PRs are reviewed in CI and fail closed

Ruling AI-REVIEW-CI-1 - `.github/workflows/ai-review.yml` reviews every PR except an all-safe one (markdown, `docs/`, NEWLY ADDED test files; a modified or deleted existing test is reviewed because several safety guards here are test files; `.github/ai-review/risky-paths.mjs`, fail closed, foundation AIR-2) with `claude -p`, posts the findings, and applies `ai-review-passed` only when there are no criticals. A risky PR with no `CLAUDE_CODE_OAUTH_TOKEN` or any review infra error is blocked (foundation Ruling AIR-1). The gate runs from the default branch (`workflow_run`, Ruling PR-TARGET-1; scripts checked out from there, PR fetched as data only) and a diff of 400 KB or more fails (foundation AIR-4). The drain holds a `risky-path` PR until it carries `ai-review-passed`.

Secret: `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`, then `gh secret set CLAUDE_CODE_OAUTH_TOKEN -R Ebda-AI-Studio/ebda-store`). The scripts under `.github/ai-review/` are copies of foundation `ci/ai-review/`, except `target.mjs`; the workflow differs from the foundation file until it takes over PR-TARGET-1.

Cost if wrong: while the secret is missing, every risky PR is red by design.

Fork PRs are never skipped and never reviewed with secrets: the check is red until a maintainer stamps exactly that commit (`controller/review`) and then adds the label `ai-review-passed` (foundation AIR-5, PR-TARGET-1).

## AI-REVIEW-LABEL-1 (2026-11-15)

Ruling AI-REVIEW-LABEL-1 - the AI review workflow removes `ai-review-passed` only on a real review verdict with critical findings (`review.mjs` writes `verdict=critical`). The classify step no longer removes it, and the 400 KB refusal, a crashed or timed-out model call and any other infra failure leave every label untouched. Evidence: PR #803 lost the controller's label 3x on 2026-11-15 and the merge drain held it. Staleness against a new head is the drain's check (label set after the head), not this workflow's. Cost if wrong: a stale label from an older head survives until the drain's set-after-head check rejects it.

## Credential switch: subscription or API credit (2026-12-09)

The review can run on the subscription token or on API credit; it stays on the subscription until switched. The repo variable `AI_REVIEW_CREDENTIAL` picks: unset, empty or `subscription` = secret `CLAUDE_CODE_OAUTH_TOKEN` (unchanged); `api` = secret `ANTHROPIC_API_KEY`; any other value fails the review. The step "Require the Claude credential (fail closed)" checks the secret of the chosen mode and names it, with the command to set it, when it is missing. In "Review the diff" only the chosen credential reaches `claude`; the other is unset, and there is no fallback from one to the other. What is reviewed and what blocks a merge do not change.

- Switch on: `gh secret set ANTHROPIC_API_KEY -R Ebda-AI-Studio/ebda-store` (it asks for the value; never put it in a command), then `gh variable set AI_REVIEW_CREDENTIAL --body api -R Ebda-AI-Studio/ebda-store`.
- Check: re-run a review; its log shows `AI review credential mode: api` (the mode only, never a value). `gh variable list -R Ebda-AI-Studio/ebda-store` shows the setting.
- Switch back: `gh variable set AI_REVIEW_CREDENTIAL --body subscription -R Ebda-AI-Studio/ebda-store` (or delete the variable).

Pinned by `tests/unit/ai-review-credential.test.ts` (runs the real step shell with a fake `claude`). Cost if wrong: a typo in the variable, or `api` without the key, turns every risky PR red until fixed; nothing merges unreviewed.
