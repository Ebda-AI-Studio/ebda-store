import assert from 'node:assert/strict';
import test from 'node:test';
import { createReviewPolicyGitHub, evaluateProtectedReview } from './review-policy-github.mjs';

const repo = 'Ebda-AI-Studio/ebda-store';
const policy = '.github/protected-review-provenance.json';
const tip = 'a'.repeat(40);
const rootTree = 'b'.repeat(40);
const policyTree = 'c'.repeat(40);
const blob = 'd'.repeat(40);
const policyBody = JSON.stringify({ repository: repo });
const root = 'https://api.github.com/repos/' + repo;

function fixture() {
  const requests = [];
  const file = { type: 'blob', mode: '100644', sha: blob, path: 'protected-review-provenance.json' };
  const contents = {
    type: 'file', path: policy, sha: blob, size: Buffer.byteLength(policyBody),
    encoding: 'base64', content: Buffer.from(policyBody).toString('base64')
  };
  const replies = new Map([
    [root + '/git/commits/' + tip, { sha: tip, tree: { sha: rootTree } }],
    [root + '/git/trees/' + rootTree, {
      truncated: false, tree: [{ type: 'tree', mode: '040000', sha: policyTree, path: '.github' }]
    }],
    [root + '/git/trees/' + policyTree, { truncated: false, tree: [file] }],
    [root + '/contents/' + policy + '?ref=' + tip, contents]
  ]);
  const api = createReviewPolicyGitHub('fixture-token', async (url, options) => {
    requests.push(url);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'Bearer fixture-token');
    return { ok: replies.has(url), json: async () => replies.get(url) };
  });
  return { api, replies, requests, file, contents };
}

test('loads only the named policy at the exact base commit and matches its Git blob', async () => {
  const { api, requests } = fixture();
  assert.equal(await api.fileAtCommit(repo, policy, tip), policyBody);
  assert.deepEqual(requests, [
    root + '/git/commits/' + tip,
    root + '/git/trees/' + rootTree,
    root + '/git/trees/' + policyTree,
    root + '/contents/' + policy + '?ref=' + tip
  ]);
});

test('rejects a symbolic policy path before the Contents API can dereference it', async () => {
  const { api, file, requests } = fixture();
  file.mode = '120000';
  await assert.rejects(api.fileAtCommit(repo, policy, tip), /regular file/);
  assert.equal(requests.length, 3);
});

test('reports absent policy only from a complete Git tree', async () => {
  const { api, replies } = fixture();
  const treeUrl = root + '/git/trees/' + policyTree;
  replies.set(treeUrl, { truncated: false, tree: [] });
  assert.equal(await api.fileAtCommit(repo, policy, tip), null);
  replies.set(treeUrl, { truncated: true, tree: [] });
  await assert.rejects(api.fileAtCommit(repo, policy, tip), /Incomplete Git tree/);
});

test('rejects mismatched object identity or malformed encoding', async () => {
  const { api, contents } = fixture();
  contents.sha = 'e'.repeat(40);
  await assert.rejects(api.fileAtCommit(repo, policy, tip), /do not match/);
  contents.sha = blob;
  contents.content += '!';
  await assert.rejects(api.fileAtCommit(repo, policy, tip), /Malformed/);
});

test('evaluates exact native review using only the loader-verified base policy', async () => {
  const target = { repository: repo, pr: 1573, head: 'f'.repeat(40) };
  const policy = { repository: repo, nativeReviewerIds: ['U_REVIEWER'] };
  let policyReads = 0;
  const result = await evaluateProtectedReview(target, {
    github: {},
    loadPolicy: async (_github, requested) => {
      assert.deepEqual(requested, target);
      policyReads++;
      return { ok: true, baseCommit: tip, policy };
    },
    readReview: async input => {
      assert.deepEqual(input, { repo, pr: target.pr, head: target.head, policy });
      return { ok: true, reason: 'exact-native-evidence-observed' };
    }
  });
  assert.equal(policyReads, 2);
  assert.deepEqual(result, { ok: true, reason: 'exact-native-evidence-observed', baseCommit: tip });
});

test('an exact positive review cannot survive changes to the protected base pin', async () => {
  let policyReads = 0;
  const result = await evaluateProtectedReview({ repository: repo, pr: 1573, head: 'f'.repeat(40) }, {
    github: {},
    loadPolicy: async () => ({ ok: true, baseCommit: policyReads++ ? rootTree : tip, policy: {} }),
    readReview: async () => ({ ok: true, reason: 'exact-native-evidence-observed' })
  });
  assert.deepEqual(result, { ok: false, reason: 'protected-review-policy-or-head-moved' });
});

test('missing trusted policy cannot trigger any review adapter', async () => {
  const missing = { ok: false, reason: 'repository has not opted in' };
  const result = await evaluateProtectedReview({ repository: repo, pr: 1573, head: 'f'.repeat(40) }, {
    github: {},
    loadPolicy: async () => missing,
    readReview: async () => assert.fail('Policy must be verified before fetching review evidence')
  });
  assert.deepEqual(result, missing);
});
