# Store provider-neutral gate activation

## Merge order and trust

1. Restore Store main through test-only #1573 and its full exact-head mutation proof. Verify the post-queue full-main run and #1571 closure.
2. Merge Store #1570 through the existing workflow as read-only staging. Foundation #371 is already merged and its main CI passed.
3. Separately review the opt-in activation. The protected default branch pins reviewer identities. GitHub verifies the author signature for the exact commit. The review gate must run with every provider credential absent using an explicitly approved independent native reviewer. No provider, author, or approved identity may write its own acceptance record.

## Protected consumers

- Trusted review workflow reads the Store policy at the immutable default-branch tip and runs the staged evaluator with the full PR head. It handles submitted and dismissed native reviews by refetching GitHub state. It never runs PR source with secrets or trusts an artifact or status supplied by the PR. Canonical GitHub workflow status remains the consumer-facing check. Keep the existing rejection rules, fork and draft handling, and reviewed gate-edit path.
- Store merge gate revalidates independent exact-head evidence on every otherwise-green poll for sensitive paths before queueing, with a full-SHA enqueue pin. Native approved reviewer identities must be distinct from PR author, commit author, signer, and committer. A current changes request, incomplete metadata, unavailable API, unverified author signature, stale SHA or unpinned reviewer fails closed. Keep Ahmad’s approval, protected-path labels, green CI, and all three queue polls.
- Keep the existing route as a controlled rollout fallback only where it already applies. Never call a paid reviewer during cutover. Enable no fallback that treats a reviewer provider outage as a pass.

## Proof for activation

One positive native review and one positive independent App receipt on genuinely signed test heads, each paired with stale-head, authored-by-reviewer, dismissed or blocked review, missing policy, copied receipt, and provider-unavailable cases. Exercise native review without any reviewer provider credential. Prove current red-main, queue, CI, owner, money/auth and review-gate-edit protections still reject missing evidence. Document the exact activated policy commit and exercise a harmless PR through the normal queue.
