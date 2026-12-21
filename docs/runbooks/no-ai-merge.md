# Merging with no AI provider (NO-AI-MERGE-1221)

Ahmad's decision, 2026-12-21: a merge must never depend on one AI provider. When every AI reviewer is unavailable, the owner's own GitHub review is enough evidence, alongside the protections that already apply.

## Who is who

- **Author:** build agents open PRs as the `Ebda Builder` GitHub App (`ebda-builder[bot]`). Commits are made through the GitHub API, so GitHub shows them as **Verified**.
- **Reviewer:** the owner's account approves natively. GitHub does not let an account approve its own PR, which is why agents no longer author PRs as the owner.
- **AI review:** optional extra evidence. It is never the only path to a merge.

## How the owner approves

Web or phone browser: open the PR → **Files changed** → **Review changes** (or **Submit review**) → **Approve** → **Submit review**.

GitHub Mobile: open the PR → **Review changes** → **Approve** → **Submit**.

Terminal:

```sh
gh pr review 1234 -R Ebda-AI-Studio/ebda-store --approve
```

Use **Request changes** to block a PR. The gate refuses to merge while a changes request stands.

## What an approval does and does not do

- It is bound to the PR's **current head commit**. A new push after the approval needs a fresh approval.
- It does not merge by itself. The merge gate still needs green CI on three consecutive polls on that exact head, then the merge queue. Red main still stops the line. Money, sign-in and destructive changes keep their extra labels.
- It never comes from an AI, a status, a label or PR text: only a native GitHub review from a pinned reviewer identity counts (`.github/protected-review-provenance.json`).
