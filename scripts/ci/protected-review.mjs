import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadProtectedProvenancePolicy } from '../foundation/protected-provenance-policy.mjs';
import { createReviewPolicyGitHub, evaluateProtectedReview } from './review-policy-github.mjs';
import { probe } from './review-provenance.mjs';

export async function protectedReview(repository, pr, head, token) {
  try {
    return await evaluateProtectedReview(
      { repository, pr, head },
      {
        github: createReviewPolicyGitHub(token),
        loadPolicy: loadProtectedProvenancePolicy,
        readReview: input => probe(input, token)
      }
    );
  } catch {
    return { ok: false, reason: 'protected-review-unavailable' };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [repository, pr, head] = process.argv.slice(2);
  let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    try {
      token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5_000
      }).trim();
    } catch {
      token = '';
    }
  }
  const decision = await protectedReview(repository, Number(pr), head, token);
  console.log(JSON.stringify(decision));
  if (!decision.ok) process.exitCode = 1;
}
