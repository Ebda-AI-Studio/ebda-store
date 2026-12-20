import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, probe } from './review-provenance.mjs';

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
