# Review provenance probe (audit only)

This tool changes no workflow, check, status, label, branch protection or merge rules. Its output is a point-in-time observation, **not** an approval, merge ticket or deploy authorization. Existing independent review, owner approval, sensitive-path and exact-head gates are untouched.

From a trusted checkout, supply a **reviewed policy file from the default branch** and a read-only token with repository and pull request metadata access:

```sh
node scripts/ci/review-provenance.mjs --repo OWNER/NAME --pr 123 --head FULL_40_CHAR_SHA --policy .github/protected-review-provenance.json
node --test scripts/ci/test-review-provenance.mjs
npx vitest run tests/unit/review-provenance-ci.test.ts
```

The policy binds `repository` (canonical GitHub owner/name) and `repositoryId` (GraphQL repository node ID), and lists `nativeReviewerIds` (stable GraphQL User node IDs). The optional `codexReviewerBotId` is a numeric GitHub Bot database ID, not a login, App display name or model name. An empty native list is allowed if the optional Bot is explicitly configured. The expected default-branch policy location for a future Foundation consumer is `.github/protected-review-provenance.json`. No policy file or identity allowlist is introduced here; the draft cannot establish its own trust anchor. Never use a policy, probe, binary, or repository configuration from the PR under test. Do not pass a token on the command line; use `GITHUB_TOKEN`. The tool prints a bounded JSON observation and exits 0 only for matching evidence, nonzero for no evidence, incomplete history, invalid settings or missing access.

- **Provenance:** open, non-draft, same-repository PR into the current default branch; expected full SHA must match both the current head and fetched commit. [GitHub signature metadata](https://docs.github.com/en/graphql/reference/git) must identify the author as signer of the valid signature, not GitHub's web-flow key. Identity evidence is for the signed tip, not attribution of every commit or proof of which assistant wrote the change.
- **Native review:** check at most 100 reviews, rejecting partial history. The latest decisive eligible state for each configured reviewer wins; comments/pending drafts provide no approval. Exclude the PR author, head author, committer and signer. A GitHub changes-requested decision, or an eligible latest changes-requested/dismissed state, blocks. A stale approval alone cannot satisfy the exact-head check.
- **Optional Codex receipt:** native approval works with no Codex config or requests. Only a configured GitHub Bot numeric ID and type can produce a receipt; unique versioned summary for this exact head, completed with no findings and no unresolved findings. Raw receipt bodies are not printed. If native evidence is insufficient, refetch an exact-head snapshot before evaluating the optional receipt. Other blockers cannot fall back to Codex. This App summary format is not a GitHub-standard approval: format drift, partial history or missing metadata fails closed; never rely on a bot's name, status, PR text or slash command alone.
- **Future gate consumer:** independently refetch and evaluate on a trusted base/default checkout with policy pinned there and fail closed on nonzero exit; separately retain required checks, repository governance and a final exact-head pin. Any future canonical AI review status must come from fresh evidence verified by the trusted base workflow, not this operator observation, and must preserve existing fork, draft and oversized-diff safeguards. The audit is not atomic with merge and does not replace GitHub or Ebda approval policy.

The normal Store Vitest unit job discovers `tests/unit/review-provenance-ci.test.ts`. That wrapper runs the same complete fixture suite in a bounded subprocess without a GitHub token, and fails CI for a nonzero exit or an empty/partially skipped run. The fixtures use fake GitHub data and simulated HTTP only.

On December 20, 2026, an operator ran the evaluator read-only against GitHub GraphQL with temporary input pins. [#1517](https://github.com/Ebda-AI-Studio/ebda-store/pull/1517) at `d9d683d` returned `exact-codex-receipt-observed` for a valid signed head and a matching clean receipt. [#1567](https://github.com/Ebda-AI-Studio/ebda-store/pull/1567) at `07b65c9` returned `unattributable-head-signature`: the exact head and commit matched and a Bot summary was present, but the head was unsigned. Both are observations, not approvals. No trusted deployment policy was enabled or actor allowlisted.

## Check the active Store policy

Run from a trusted Store checkout after fetching main. The verifier reads the default branch policy and the current PR from GitHub.

```sh
node scripts/ci/protected-review.mjs Ebda-AI-Studio/ebda-store PR_NUMBER FULL_HEAD_SHA
```

A positive result names the evidence type and the protected base commit. A native approval must come from an approved GitHub account that is separate from the PR author, commit author, committer and signer. An independent Codex App receipt can also satisfy the policy for a verified signed head. Green CI, required owner approval and the protected queue still govern the merge. The legacy Claude path uses a subscription and refuses paid API mode.
