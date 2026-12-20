# Review provenance probe (audit only)

This tool changes no workflow, check, status, label, branch protection or merge rules. Its output is a point-in-time observation, **not** an approval, merge ticket or deploy authorization. Existing independent review, owner approval, sensitive-path and exact-head gates are untouched.

From a trusted checkout, supply a **reviewed policy file from the default branch** and a read-only token with repository and pull request metadata access:

```sh
node scripts/ci/review-provenance.mjs --repo OWNER/NAME --pr 123 --head FULL_40_CHAR_SHA --policy .github/protected-review-provenance.json
node --test scripts/ci/test-review-provenance.mjs
```

The policy binds `repository` (canonical GitHub owner/name) and `repositoryId` (GraphQL repository node ID), and lists `nativeReviewerIds` (stable GraphQL User node IDs). The optional `codexReviewerBotId` is a numeric GitHub Bot database ID, not a login, App display name or model name. An empty native list is allowed if the optional Bot is explicitly configured. The expected default-branch policy location for a future Foundation consumer is `.github/protected-review-provenance.json`. No policy file or identity allowlist is introduced here; the draft cannot establish its own trust anchor. Never use a policy, probe, binary, or repository configuration from the PR under test. Do not pass a token on the command line; use `GITHUB_TOKEN`. The tool prints a bounded JSON observation and exits 0 only for matching evidence, nonzero for no evidence, incomplete history, invalid settings or missing access.

- **Provenance:** open, non-draft, same-repository PR into the current default branch; expected full SHA must match both the current head and fetched commit. [GitHub signature metadata](https://docs.github.com/en/graphql/reference/git) must identify the author as signer of the valid signature, not GitHub's web-flow key. Identity evidence is for the signed tip, not attribution of every commit or proof of which assistant wrote the change.
- **Native review:** check at most 100 reviews, rejecting partial history. The latest decisive eligible state for each configured reviewer wins; comments/pending drafts provide no approval. Exclude the PR author, head author, committer and signer. A GitHub changes-requested decision, or an eligible latest changes-requested/dismissed state, blocks. A stale approval alone cannot satisfy the exact-head check.
- **Optional Codex receipt:** native approval works with no Codex config or requests. Only a configured GitHub Bot numeric ID and type can produce a receipt; unique versioned summary for this exact head, completed with no findings and no unresolved findings. Raw receipt bodies are not printed. If native evidence is insufficient, refetch an exact-head snapshot before evaluating the optional receipt. Other blockers cannot fall back to Codex. This App summary format is not a GitHub-standard approval: format drift, partial history or missing metadata fails closed; never rely on a bot's name, status, PR text or slash command alone.
- **Future gate consumer:** independently refetch and evaluate on a trusted base/default checkout with policy pinned there and fail closed on nonzero exit; separately retain required checks, repository governance and a final exact-head pin. Any future canonical AI review status must come from fresh evidence verified by the trusted base workflow, not this operator observation, and must preserve existing fork, draft and oversized-diff safeguards. The audit is not atomic with merge and does not replace GitHub or Ebda approval policy.

The fixture suite uses fake GitHub data and simulated HTTP only; it neither queries nor writes any live PR.
