import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, requestedHead, verdict } from '../../.github/ai-review/target.mjs';

const repo = 'Ebda-AI-Studio/ebda-store';
const head = 'a'.repeat(40);
const run = { event: 'pull_request', head_sha: head, head_repository: { id: 12, full_name: repo } };
const neutral = { ok: true, reason: 'exact-native-evidence-observed' };
const candidate = { run, repo, pr: { draft: false, labels: [] }, issueEvents: [], statuses: [] };

test('verified native evidence can produce the canonical status without an AI provider', () => {
  const decision = decide({ ...candidate, evidence: neutral });
  assert.equal(decision.mode, 'protected');
  assert.equal(verdict(decision).state, 'failure');
  assert.deepEqual(verdict({ ...decision, classify: 'success' }), {
    state: 'success',
    description: 'Verified protected review: exact-native-evidence-observed'
  });
});

test('a prior protected pass cannot survive missing or dismissed evidence', () => {
  const earlier = [{ conclusion: 'success', completed_at: '2026-12-20T10:00:00Z' }];
  const statuses = [{ context: 'AI review', description: 'Verified protected review: exact-native-evidence-observed' }];
  assert.equal(decide({ ...candidate, statuses, earlier, evidence: { ok: false } }).mode, 'fail');
  assert.equal(decide({ ...candidate, evidence: { ok: false, reason: 'allowlisted-review-dismissed-or-changes-requested' } }).mode, 'fail');
});

test('review policy cannot activate for forks or drafts', () => {
  const fork = { ...run, head_repository: { id: 99, full_name: 'Fork/ebda-store' } };
  assert.equal(decide({ ...candidate, run: fork, evidence: neutral }).mode, 'fail');
  assert.equal(decide({ ...candidate, pr: { ...candidate.pr, draft: true }, evidence: neutral }).mode, 'none');
});

test('review events use an unambiguous GitHub association, never a synthetic merge SHA', () => {
  const event = {
    ...run,
    event: 'pull_request_review',
    head_sha: 'b'.repeat(40),
    pull_requests: [{ base: { repo: { id: 12 } }, head: { repo: { id: 12 }, sha: head, ref: 'topic' } }]
  };
  assert.equal(requestedHead(event, 12)?.head_sha, head);
  assert.equal(requestedHead(event, 99), null);
  assert.equal(requestedHead({ ...event, pull_requests: [...event.pull_requests, ...event.pull_requests] }, 12), null);
  assert.equal(requestedHead({ ...event, pull_requests: undefined }, 12), null);
});
