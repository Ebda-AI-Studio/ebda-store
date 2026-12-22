// Read-only GitHub adapter for Foundation's protected provenance policy loader.
const policyPath = '.github/protected-review-provenance.json';
const objectId = /^[a-f0-9]{40}$/;
const repoName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i;
const maxPolicyBytes = 8192;

function repositoryPath(repository) {
  if (typeof repository !== 'string' || !repoName.test(repository)) {
    throw new Error('Invalid GitHub repository');
  }
  return '/repos/' + repository.split('/').map(encodeURIComponent).join('/');
}

function requireObjectId(id) {
  if (typeof id !== 'string' || !objectId.test(id)) throw new Error('Invalid Git object ID');
  return id;
}

function treeEntry(tree, path) {
  if (tree?.truncated !== false || !Array.isArray(tree.tree)) {
    throw new Error('Incomplete Git tree');
  }
  const entries = tree.tree.filter(entry => entry.path === path);
  if (entries.length > 1) throw new Error('Ambiguous Git tree entry');
  return entries[0] ?? null;
}

export function createReviewPolicyGitHub(token, request = fetch) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('GitHub read token required');

  async function get(path) {
    const reply = await request('https://api.github.com' + path, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'user-agent': 'ebda-review-policy'
      }
    });
    if (!reply.ok) throw new Error('GitHub policy read failed');
    return reply.json();
  }

  return {
    repository(repository) {
      return get(repositoryPath(repository));
    },

    pullRequest(repository, number) {
      if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid pull request');
      return get(repositoryPath(repository) + '/pulls/' + number);
    },

    async branchTip(repository, branch) {
      if (typeof branch !== 'string' || !branch || branch === '.' || branch === '..') {
        throw new Error('Invalid default branch');
      }
      const result = await get(repositoryPath(repository) + '/branches/' + encodeURIComponent(branch));
      return result.name === branch ? requireObjectId(result.commit?.sha) : null;
    },

    async fileAtCommit(repository, path, tip) {
      if (path !== policyPath) throw new Error('Unexpected review policy path');
      const root = repositoryPath(repository);
      const commit = await get(root + '/git/commits/' + requireObjectId(tip));
      if (commit.sha !== tip) throw new Error('Policy commit mismatch');

      const directory = treeEntry(await get(root + '/git/trees/' + requireObjectId(commit.tree?.sha)), '.github');
      if (!directory) return null;
      if (directory.type !== 'tree' || directory.mode !== '040000') {
        throw new Error('Policy directory is not a Git tree');
      }
      const file = treeEntry(
        await get(root + '/git/trees/' + requireObjectId(directory.sha)),
        'protected-review-provenance.json'
      );
      if (!file) return null;
      // Contents can dereference an in-repo symlink. Check the exact tree mode first.
      if (file.type !== 'blob' || file.mode !== '100644') throw new Error('Policy is not a regular file');

      const content = await get(root + '/contents/' + policyPath + '?ref=' + tip);
      if (content.type !== 'file' || content.path !== policyPath ||
          content.sha !== requireObjectId(file.sha) || content.encoding !== 'base64' ||
          !Number.isSafeInteger(content.size) || content.size < 1 || content.size > maxPolicyBytes ||
          typeof content.content !== 'string' || content.content.length > maxPolicyBytes * 2) {
        throw new Error('Policy contents do not match the Git tree');
      }
      const base64 = content.content.replaceAll('\n', '');
      const bytes = Buffer.from(base64, 'base64');
      if (bytes.length !== content.size || bytes.toString('base64') !== base64) {
        throw new Error('Malformed GitHub policy encoding');
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
  };
}

// Recheck the protected pin after reading reviewer evidence. A moving policy
// or PR head must be evaluated again by the gate on a fresh snapshot.
export async function evaluateProtectedReview(target, { github, loadPolicy, readReview }) {
  const pinned = await loadPolicy(github, target);
  if (!pinned.ok) return pinned;

  const review = await readReview({ repo: target.repository, pr: target.pr, head: target.head, policy: pinned.policy });
  if (!review.ok) return review;

  const current = await loadPolicy(github, target);
  if (!current.ok || current.baseCommit !== pinned.baseCommit) {
    return { ok: false, reason: 'protected-review-policy-or-head-moved' };
  }
  return { ...review, baseCommit: pinned.baseCommit };
}
