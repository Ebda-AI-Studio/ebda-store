import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, probe, touchesProtectedPath } from './review-provenance.mjs';

const repo = 'Example/store';
const head = 'a'.repeat(40);
const stale = 'b'.repeat(40);
const user = (id, databaseId) => ({ __typename: 'User', id, databaseId });
const authored = user('author', 1);
const reviewed = user('reviewer', 2);
const approve = (extra = {}) => ({
  author: reviewed, state: 'APPROVED', submittedAt: '2026-12-20T02:00:00Z', commit: { oid: head }, ...extra,
});
const collection = (...nodes) => ({ totalCount: nodes.length, nodes, pageInfo: { hasPreviousPage: false, hasNextPage: false } });
const fixture = () => {
  const policy = { repository: repo, repositoryId: 'repository', nativeReviewerIds: [reviewed.id] };
  const commit = { oid: head, author: { user: authored }, committer: { user: authored },
    signature: { isValid: true, state: 'VALID', wasSignedByGitHub: false, signer: authored } };
  const pull = { number: 23, state: 'OPEN', isDraft: false, headRefOid: head, baseRefName: 'main',
    reviewDecision: null, author: authored, headRepository: { id: 'repository' }, reviews: collection(approve()) };
  const snapshot = { data: { repository: { id: 'repository', nameWithOwner: repo, defaultBranchRef: { name: 'main' },
    object: commit, pullRequest: pull } } };
  return { snapshot, pull, commit, policy, input: { repo, pr: 23, head, policy } };
};

test('accepts a verified attributable head and allowlisted independent native approval', () => {
  const f = fixture();
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: true, reason: 'exact-native-evidence-observed' });
});

for (const [name, alter, reason] of [
  ['partial GraphQL response', f => { f.snapshot.errors = [{}]; }, 'github-snapshot-unavailable'],
  ['wrong repository ID', f => { f.policy.repositoryId = 'different'; }, 'not-current-same-repo-ready-default-branch-head'],
  ['fork', f => { f.pull.headRepository.id = 'fork'; }, 'not-current-same-repo-ready-default-branch-head'],
  ['moved head', f => { f.pull.headRefOid = stale; }, 'not-current-same-repo-ready-default-branch-head'],
  ['wrong commit object', f => { f.commit.oid = stale; }, 'not-current-same-repo-ready-default-branch-head'],
  ['draft', f => { f.pull.isDraft = true; }, 'not-current-same-repo-ready-default-branch-head'],
  ['nondefault base', f => { f.pull.baseRefName = 'next'; }, 'not-current-same-repo-ready-default-branch-head'],
  ['missing signature', f => { delete f.commit.signature; }, 'unattributable-head-signature'],
  ['web-flow signature', f => { f.commit.signature.wasSignedByGitHub = true; }, 'unattributable-head-signature'],
  ['signature belongs to another person', f => { f.commit.signature.signer = reviewed; }, 'unattributable-head-signature'],
  ['unverified signature', f => { f.commit.signature.isValid = false; }, 'unattributable-head-signature'],
  ['self-review', f => { f.policy.nativeReviewerIds = [authored.id]; f.pull.reviews = collection(approve({ author: authored })); }, 'no-independent-exact-head-native-approval'],
  ['non-allowlisted review', f => { f.policy.nativeReviewerIds = ['someoneElse']; }, 'no-independent-exact-head-native-approval'],
  ['stale approval', f => { f.pull.reviews = collection(approve({ commit: { oid: stale } })); }, 'no-independent-exact-head-native-approval'],
  ['dismissal', f => { f.pull.reviews = collection(approve({ state: 'DISMISSED' })); }, 'allowlisted-review-dismissed-or-changes-requested'],
  ['newer changes requested', f => { f.pull.reviews = collection(approve(), approve({ state: 'CHANGES_REQUESTED', submittedAt: '2026-12-20T02:01:00Z' })); }, 'allowlisted-review-dismissed-or-changes-requested'],
  ['GitHub indicates a review hold', f => { f.pull.reviewDecision = 'CHANGES_REQUESTED'; }, 'changes-requested'],
  ['truncated reviews', f => { f.pull.reviews.pageInfo.hasPreviousPage = true; }, 'incomplete-github-review-history'],
  ['ties cannot be ordered', f => { f.pull.reviews = collection(approve(), approve({ state: 'DISMISSED' })); }, 'ambiguous-allowlisted-review-order'],
]) {
  test(name + ' fails closed', () => {
    const f = fixture();
    alter(f);
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason });
  });
}

test('a later non-decisive comment does not replace approval', () => {
  const f = fixture();
  f.pull.reviews = collection(approve(), approve({ state: 'COMMENTED', submittedAt: '2026-12-20T02:01:00Z' }));
  assert.equal(evaluate(f.snapshot, f.input).ok, true);
});

// Builder-bot path (NO-AI-MERGE-1221): real GitHub shape of PR #1576 commit 4ab93143.
const botUser = { id: 'BOT_kgDOFin2mQ', databaseId: 371848857 };
const ahmad = { __typename: 'User', id: 'U_kgDODsmJSA', databaseId: 3 };
const webFlowId = 'MDQ6VXNlcjE5ODY0NDQ3';
const bot = () => {
  const f = fixture();
  f.policy.builderBotIds = [371848857];
  f.policy.nativeReviewerIds = [ahmad.id];
  f.pull.author = { __typename: 'Bot', login: 'ebda-builder', ...botUser };
  f.commit.author = { email: '371848857+ebda-builder[bot]@users.noreply.github.com', user: { ...botUser } };
  f.commit.committer = { name: 'GitHub', email: 'noreply@github.com', user: null };
  f.commit.signature = { isValid: true, state: 'VALID', wasSignedByGitHub: true,
    signer: { login: 'web-flow', databaseId: 19864447, id: webFlowId } };
  f.pull.reviews = collection(approve({ author: ahmad }));
  return f;
};

test('builder bot: GitHub-signed bot head plus exact-head human approval is accepted', () => {
  const f = bot();
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: true, reason: 'exact-native-evidence-observed' });
});

const sig = 'unattributable-head-signature';
const noApproval = 'builder-pr-needs-native-human-approval';
const badPolicy = 'invalid-input-or-policy';
for (const [name, alter, reason] of [
  ['bot not in builderBotIds', f => { f.policy.builderBotIds = [5]; }, sig],
  ['builderBotIds missing', f => { delete f.policy.builderBotIds; }, sig],
  ['pull author a User claiming to be the bot', f => { f.pull.author = { __typename: 'User', login: 'ebda-builder', ...botUser }; }, sig],
  ['commit author a different bot', f => { f.commit.author.user = { id: 'BOT_other', databaseId: 9 }; }, sig],
  ['commit author has no user', f => { f.commit.author.user = null; }, sig],
  ['committer with a user', f => { f.commit.committer.user = { id: 'U_x', databaseId: 8 }; }, sig],
  ['committer missing', f => { f.commit.committer = null; }, sig],
  ['committer email not noreply', f => { f.commit.committer.email = 'evil@example.com'; }, sig],
  ['web-flow signer without GitHub-signed flag', f => { f.commit.signature.wasSignedByGitHub = false; }, sig],
  ['signer other id', f => { f.commit.signature.signer.databaseId = 12345; }, sig],
  ['signer other login', f => { f.commit.signature.signer.login = 'someone'; }, sig],
  ['signature missing', f => { delete f.commit.signature; }, sig],
  ['invalid signature', f => { f.commit.signature.isValid = false; }, sig],
  ['signature state not VALID', f => { f.commit.signature.state = 'UNKNOWN_KEY'; }, sig],
  ['stale approval', f => { f.pull.reviews = collection(approve({ author: ahmad, commit: { oid: stale } })); }, noApproval],
  ['changes requested', f => { f.pull.reviews = collection(approve({ author: ahmad, state: 'CHANGES_REQUESTED' })); }, 'allowlisted-review-dismissed-or-changes-requested'],
  ['review by the bot itself', f => { f.policy.nativeReviewerIds = [botUser.id]; f.pull.reviews = collection(approve({ author: { __typename: 'Bot', ...botUser } })); }, noApproval],
  ['review by the web-flow signer', f => { f.policy.nativeReviewerIds = [webFlowId]; f.pull.reviews = collection(approve({ author: { __typename: 'User', id: webFlowId } })); }, noApproval],
  ['builderBotIds contains codexReviewerBotId', f => { f.policy.codexReviewerBotId = 371848857; }, badPolicy],
  ['builderBotIds without native reviewers', f => { f.policy.nativeReviewerIds = []; f.policy.codexReviewerBotId = 42; }, badPolicy],
  ['builderBotIds as string', f => { f.policy.builderBotIds = '371848857'; }, badPolicy],
  ['builderBotIds empty', f => { f.policy.builderBotIds = []; }, badPolicy],
  ['builderBotIds zero', f => { f.policy.builderBotIds = [0]; }, badPolicy],
  ['builderBotIds duplicate', f => { f.policy.builderBotIds = [371848857, 371848857]; }, badPolicy],
  ['builderBotIds five items', f => { f.policy.builderBotIds = [1, 2, 3, 4, 371848857]; }, badPolicy],
  ['builderBotIds non-integer', f => { f.policy.builderBotIds = [1.5]; }, badPolicy],
]) {
  test('builder bot: ' + name + ' fails closed', () => {
    const f = bot();
    alter(f);
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason });
  });
}

test('builder bot: a human GitHub-signed head is still refused even when builderBotIds is set', () => {
  const f = fixture();
  f.policy.builderBotIds = [1];
  f.commit.signature.wasSignedByGitHub = true;
  assert.equal(evaluate(f.snapshot, f.input).reason, sig);
});

const botReceipt = f => {
  f.policy.codexReviewerBotId = 42;
  f.pull.comments = collection({ author: { __typename: 'Bot', databaseId: 42 },
    body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
      JSON.stringify({ code_review: { commit_sha: head, status: 'completed', has_any_findings: false, has_unresolved_findings: false } }) + ' -->' });
};

// AI-SCOPE-BOT-1221: the AI receipt counts for a builder PR unless a changed path is in the money / auth / deploy list
// (scripts/ci/deploy-change-paths.json) or a file is renamed, copied or type-changed. Those need the pinned human.
const files = (...paths) => ({ totalCount: paths.length, pageInfo: { hasNextPage: false },
  nodes: paths.map(p => (typeof p === 'string' ? { path: p, changeType: 'MODIFIED' } : p)) });
const moneyNeedsHuman = 'builder-pr-money-needs-native-human-approval';
const botDocsOnly = f => {
  f.pull.reviews = collection();
  botReceipt(f);
};

test('builder bot: AI receipt + non-money paths (docs, a NEW test, admin UI, a modified test) + no native approval is accepted', () => {
  const f = bot();
  botDocsOnly(f);
  f.pull.files = files('docs/readme.md', 'README.md', 'docs/img/a.png',
    { path: 'tests/unit/new-thing.test.ts', changeType: 'ADDED' }, { path: 'docs/old.md', changeType: 'DELETED' },
    'apps/admin/src/app/page.tsx', 'tests/unit/claude-md-cap.test.ts', 'package.json', 'scripts/ci/merge-gate.sh');
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: true, reason: 'exact-codex-receipt-observed' });
});

for (const path of [
  // money code the earlier deploy-change list missed
  'packages/repo/src/do/job-ops-b.ts', 'packages/repo/src/do/returns.ts', 'packages/repo/src/do/stock-books.ts',
  'packages/repo/src/do/payouts-journals.ts', 'apps/api/src/services/order.service.ts',
  'apps/api/src/services/return.service.ts', 'apps/api/src/services/cod-collection.service.ts',
  // money / auth already on that list
  'apps/api/src/services/accounting/posting/refund-posting.ts', 'packages/repo/src/do/payments.ts',
  'apps/api/src/middleware/auth.ts', 'apps/api/src/routes/auth.routes.ts',
  // the WhatsApp bridge creates orders from chat, records COD outcomes and picks wallet payment (review round 5)
  'apps/api/src/lib/wa/bridge/service.ts', 'apps/api/src/lib/wa/bridge/do-port.ts', 'apps/api/src/lib/wa/bridge/owner-tools.ts',
  'apps/api/src/lib/wa/standing-state.ts', 'apps/api/src/lib/wa/store-events-consumer.ts',
  // what a shopper pays (review round 4): pricing, promotions, tax, cart, coupon, price resolver
  'packages/repo/src/do/pricing.ts', 'packages/repo/src/do/promotions.ts', 'packages/repo/src/do/tax.ts',
  'apps/api/src/lib/order-pricing.ts', 'apps/api/src/lib/cart-pricing.ts', 'apps/api/src/services/cart.service.ts',
  'apps/api/src/services/coupon.service.ts', 'apps/api/src/services/price-resolver.service.ts',
  'apps/api/src/services/promotion.service.ts', 'apps/api/src/services/promotion-resolver.ts',
  'apps/api/src/services/bundle.service.ts', 'apps/api/src/services/tax.service.ts',
  'packages/shared/src/bundle-pricing.ts', 'packages/shared/src/commerce/coupon-math.ts', 'apps/api/src/lib/coupon-override.ts',
  'apps/api/src/services/gold-rate/repricer.ts', 'apps/api/src/lib/inngest/functions/order-created.ts',
  'packages/repo/src/do/cod-fee.ts', 'packages/repo/src/do/fiscal-lines.ts', 'apps/api/src/services/wallet.service.ts',
  'apps/api/src/services/accounting/journal.service.ts', 'apps/api/src/services/carriers/booking-cash.ts',
  // destructive / infra
  'apps/api/migrations/0042_drop_x.sql', 'apps/api/wrangler.jsonc', '.github/workflows/cf-api-deploy.yml',
]) {
  test('builder bot: AI receipt + ' + path + ' is on the money / auth / deploy list and needs the human', () => {
    const f = bot();
    botDocsOnly(f);
    f.pull.files = files('docs/readme.md', path);
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: moneyNeedsHuman });
    // the human's exact-head approval is still enough on the same files
    f.pull.reviews = collection(approve({ author: ahmad }));
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: true, reason: 'exact-native-evidence-observed' });
  });
}

// GitHub reports only the NEW path of a rename or copy: a money file renamed to a docs name must not look safe.
for (const changeType of ['RENAMED', 'COPIED', 'CHANGED']) {
  test('builder bot: AI receipt + a ' + changeType + ' file under a safe-looking name needs the human', () => {
    const f = bot();
    botDocsOnly(f);
    f.pull.files = files({ path: 'docs/notes.md', changeType });
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: moneyNeedsHuman });
  });
}

test('builder bot: unknown change types and empty paths are protected', () => {
  for (const node of [
    { path: 'tests/unit/new.test.ts', changeType: 'ADDED_X' },
    { path: 'tests/unit/new.test.ts' },
    { path: '', changeType: 'ADDED' },
  ]) {
    const f = bot();
    botDocsOnly(f);
    f.pull.files = files(node);
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: moneyNeedsHuman });
  }
});

test('builder bot: an empty file list is protected', () => {
  const f = bot();
  botDocsOnly(f);
  f.pull.files = files();
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: moneyNeedsHuman });
});

for (const [name, alter] of [
  ['file list missing', f => { delete f.pull.files; }],
  ['file list truncated', f => { f.pull.files.pageInfo.hasNextPage = true; }],
  ['file count mismatch', f => { f.pull.files.totalCount = 101; }],
  ['file row without a path', f => { f.pull.files.nodes.push({ changeType: 'MODIFIED' }); f.pull.files.totalCount = 2; }],
]) {
  test('builder bot: AI receipt with an unreadable file list (' + name + ') needs the human', () => {
    const f = bot();
    f.pull.reviews = collection();
    botReceipt(f);
    f.pull.files = files('docs/readme.md');
    alter(f);
    assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: moneyNeedsHuman });
  });
}

test('builder bot: AI receipt for another head, a pending or findings receipt is still refused', () => {
  for (const overrides of [{ commit_sha: stale }, { status: 'in_progress' }, { has_any_findings: true }]) {
    const f = bot();
    f.pull.reviews = collection();
    f.policy.codexReviewerBotId = 42;
    f.pull.comments = collection(receipt(overrides));
    f.pull.files = files('docs/readme.md');
    assert.equal(evaluate(f.snapshot, f.input).ok, false);
  }
});

test('builder bot: AI receipt from the bot itself or a User copy is refused', () => {
  for (const actor of [{ __typename: 'Bot', databaseId: 371848857 }, user('copy', 42)]) {
    const f = bot();
    f.pull.reviews = collection();
    f.policy.codexReviewerBotId = 42;
    f.pull.comments = collection(receipt({}, actor));
    f.pull.files = files('docs/readme.md');
    assert.equal(evaluate(f.snapshot, f.input).ok, false);
  }
});

test('builder bot: no Codex configured and no human approval -> builder-pr-needs-native-human-approval', () => {
  const f = bot();
  f.pull.reviews = collection();
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: noApproval });
});

test('builder bot: a clean Codex receipt does not rescue a protected-path PR with a stale human approval', () => {
  const f = bot();
  f.pull.reviews = collection(approve({ author: ahmad, commit: { oid: stale } }));
  botReceipt(f);
  f.pull.files = files('packages/repo/src/do/ledger.ts');
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: false, reason: moneyNeedsHuman });
});

test('builder bot: Codex receipt plus exact-head human approval is accepted on native evidence', () => {
  const f = bot();
  botReceipt(f);
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: true, reason: 'exact-native-evidence-observed' });
});

test('builder bot: probe asks native first, then fetches the Codex receipt for a non-money builder PR', async () => {
  const f = bot();
  f.pull.reviews = collection();
  botReceipt(f);
  f.pull.files = files('docs/readme.md');
  const seen = [];
  const result = await probe(f.input, 'fixture-token', async (_url, options) => {
    seen.push(JSON.parse(options.body).variables.withCodex);
    return { ok: true, json: async () => f.snapshot };
  });
  assert.deepEqual(seen, [false, true]);
  assert.deepEqual(result, { ok: true, reason: 'exact-codex-receipt-observed' });
});

test('builder bot: probe on a money builder PR with only a Codex receipt refuses', async () => {
  const f = bot();
  f.pull.reviews = collection();
  botReceipt(f);
  f.pull.files = files('packages/repo/src/do/refund.ts');
  const result = await probe(f.input, 'fixture-token', async () => ({ ok: true, json: async () => f.snapshot }));
  assert.equal(result.reason, moneyNeedsHuman);
});

test('builder bot: probe with a native approval never needs the Codex fetch', async () => {
  const f = bot();
  f.policy.codexReviewerBotId = 42;
  const seen = [];
  const result = await probe(f.input, 'fixture-token', async (_url, options) => {
    seen.push(JSON.parse(options.body).variables.withCodex);
    return { ok: true, json: async () => f.snapshot };
  });
  assert.deepEqual(seen, [false]);
  assert.equal(result.reason, 'exact-native-evidence-observed');
});

const receipt = (overrides = {}, actor = { __typename: 'Bot', databaseId: 42 }) => ({
  author: actor,
  body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
    JSON.stringify({ code_review: { commit_sha: head, status: 'completed', has_any_findings: false,
      has_unresolved_findings: false, ...overrides } }) + ' -->',
});
const codex = () => {
  const f = fixture();
  f.policy.codexReviewerBotId = 42;
  f.pull.reviews = collection();
  f.pull.comments = collection(receipt());
  return f;
};

test('accepts explicitly configured official App receipt without a native reviewer', () => {
  const f = codex();
  f.policy.nativeReviewerIds = [];
  assert.deepEqual(evaluate(f.snapshot, f.input), { ok: true, reason: 'exact-codex-receipt-observed' });
});

for (const [name, alter] of [
  ['unconfigured Bot', f => { delete f.policy.codexReviewerBotId; }],
  ['different Bot', f => { f.pull.comments = collection(receipt({}, { __typename: 'Bot', databaseId: 7 })); }],
  ['copied by User', f => { f.pull.comments = collection(receipt({}, user('copy', 42))); }],
  ['dependent Bot identity', f => { f.policy.codexReviewerBotId = authored.databaseId; }],
  ['duplicate summaries', f => { f.pull.comments = collection(receipt(), receipt()); }],
  ['truncated comments', f => { f.pull.comments.pageInfo.hasPreviousPage = true; }],
  ['stale receipt', f => { f.pull.comments = collection(receipt({ commit_sha: stale })); }],
  ['pending receipt', f => { f.pull.comments = collection(receipt({ status: 'in_progress' })); }],
  ['findings', f => { f.pull.comments = collection(receipt({ has_any_findings: true })); }],
  ['uncertain unresolved findings', f => { f.pull.comments = collection(receipt({ has_unresolved_findings: null })); }],
  ['malformed receipt', f => { f.pull.comments.nodes[0].body = f.pull.comments.nodes[0].body.replace('{"code_review":', '{bad:'); }],
  ['active native changes request', f => { f.pull.reviews = collection(approve({ state: 'CHANGES_REQUESTED' })); }],
]) {
  test('Codex: ' + name + ' fails closed', () => {
    const f = codex();
    alter(f);
    assert.equal(evaluate(f.snapshot, f.input).ok, false);
  });
}

test('valid native evidence never requests Codex comments even with adapter configured', async () => {
  const f = fixture();
  f.policy.codexReviewerBotId = 42;
  const seen = [];
  const result = await probe(f.input, 'fixture-token', async (url, request) => {
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(request.redirect, 'error');
    const body = JSON.parse(request.body);
    assert.match(body.query, /^query\s*\(/);
    seen.push(body.variables);
    return { ok: true, json: async () => f.snapshot };
  });
  assert.deepEqual(seen, [{ owner: 'Example', name: 'store', pr: 23, head, withCodex: false }]);
  assert.equal(result.reason, 'exact-native-evidence-observed');
});

test('optional Codex fallback refetches the same exact-head snapshot and fails when head moves', async () => {
  const f = codex();
  let calls = 0;
  const result = await probe(f.input, 'fixture-token', async (_url, options) => {
    calls++;
    const variables = JSON.parse(options.body).variables;
    assert.equal(variables.head, head);
    assert.equal(variables.withCodex, calls === 2);
    if (calls === 2) f.pull.headRefOid = stale;
    return { ok: true, json: async () => f.snapshot };
  });
  assert.equal(calls, 2);
  assert.equal(result.reason, 'not-current-same-repo-ready-default-branch-head');
});

test('API failure and missing token cannot produce a passing verdict', async () => {
  const f = fixture();
  assert.equal((await probe(f.input, '', () => assert.fail('request made'))).reason, 'github-read-token-missing');
  assert.equal((await probe(f.input, 'fixture-token', async () => ({ ok: false }))).reason, 'github-snapshot-unavailable');
});

// GUARD (AI-SCOPE-BOT-1221): the money list is a hand-kept regex list, so a NEW money module must not slip past it. Every non-test source
// file under the money dirs that talks about piasters / refunds / payouts / ledger / journals / COD (6+ mentions) must be on the list,
// unless it is in the reviewed INCIDENTAL set below (reports, mail, push, analytics: they only mention money). Adding a file to
// INCIDENTAL is a conscious "this is not money code" call that shows up in review.
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Reviewed as "only mentions money" (reports, notifications, analytics, AI/CI tooling, caches, store lifecycle, the WhatsApp bridge, plain types).
const INCIDENTAL = [
  /^packages\/repo\/src\/do\/(do-metrics|smart-layer|analytics-ops|analytics-reads)\.ts$/,
  /^apps\/api\/src\/services\/(analytics|customer-aggregate|email|onesignal|store|onboarding|abandoned-cart|setup-guide|provisioning|shipping-carrier|ai|domain-claim|feature|gmail-alert-poller|lifecycle-emails|notification-dispatcher|pixels-capi|provider-verification|recommendation|socket|storage|trust-requests|usage-aggregates|attention)\.service\.ts$/,
  /^apps\/api\/src\/services\/(attention\.rules|webhook-events|webhook-payload)\.ts$/,
  /^apps\/api\/src\/services\/(answer-engine|platform)\//,
  /^apps\/api\/src\/lib\/(ai|catalogue-feed|ci|jobs)\//,
  /^apps\/api\/src\/lib\/(abuse-config|ai-quota|b2b-invalidate|carrier-http|definer|edge-cache|effective-inventory-sql|order-timeline|owner-new-order-mail|product-feed|public-cache|query-params|repo-factory|wishlist-card)\.ts$/,
  /^apps\/api\/src\/lib\/store-[a-z-]+\.ts$/,
  /^apps\/api\/src\/lib\/inngest\/(client|webhook-offload\.guard)\.ts$/,
  /^apps\/api\/src\/lib\/inngest\/functions\/(alerts-failure-watch|audit-log-archive|bulk-ai-aeo|ebda-ads-conversion|index|store-usage-snapshot|wa-store-events)\.ts$/,
  /^packages\/shared\/src\/(barcode\/labels|brand\/index|catalogue\/(schema|stage)|features|index|notifications|order-event-labels|store-mcp-skills|trial-end)\.ts$/,
  /^packages\/shared\/src\/(foundation\/(contracts|smart-layer)|region|types|whatsapp)\//,
  /^packages\/shared\/src\/schemas\/list-filters\.ts$/,
  // a table of Cloudflare's own prices from the foundation; nothing in the Store imports it
  /^packages\/shared\/src\/foundation\/cf-cost\.ts$/,
];
const sourceFiles = (dir, deep) => readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).flatMap(e => {
  const rel = dir + '/' + e.name;
  if (e.isDirectory()) return deep && !/^(__tests__|email-templates)$/.test(e.name) ? sourceFiles(rel, deep) : [];
  return /\.ts$/.test(e.name) && !/\.(test|spec)\.ts$/.test(e.name) ? [rel] : [];
});
const MONEY_WORDS = /price|pricing|discount|coupon|promo|tax|vat|piast(?:er|re)s?|refund|payout|ledger|journal|\bcod\b|wallet|payment|invoice|billing/gi;
test('guard: every money-looking module under the money dirs is on the money / auth list', () => {
  // A file is money-looking when its NAME says so, or when its text mentions money 10+ times.
  const missing = [
    ...sourceFiles('packages/repo/src/do', false), ...sourceFiles('apps/api/src/services', true),
    ...sourceFiles('apps/api/src/lib', true), ...sourceFiles('packages/shared/src', true),
  ].filter(file => {
    if (INCIDENTAL.some(r => r.test(file))) return false;
    const nameHit = new RegExp(MONEY_WORDS.source, 'i').test(path.basename(file));
    const hits = (readFileSync(path.join(repoRoot, file), 'utf8').match(MONEY_WORDS) ?? []).length;
    if (!nameHit && hits < 10) return false;
    return !touchesProtectedPath({ totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ path: file, changeType: 'MODIFIED' }] });
  });
  assert.deepEqual(missing, [], 'add these to scripts/ci/deploy-change-paths.json (money) or, if only mentioning money, to INCIDENTAL');
});
