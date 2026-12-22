/**
 * GROUPS-1222 / retro-1222: the AI review carries an earlier verdict to a new head only when the PUSH ITSELF touches no
 * money / auth / migration / workflow path. Labels alone are not enough: a push that adds a money file to a PR that
 * was labelled nothing must be reviewed. The delta is the files changed between the last reviewed head and this one.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs without types
import {
  decide,
  hadProtectedReview,
  riskyDelta,
  priorHeadSha,
} from '../../.github/ai-review/target.mjs';

const REPO = 'o/r';
const SHA = 'c'.repeat(40);
const job = (conclusion: string) => ({
  conclusion,
  completed_at: '2026-12-08T10:05:00Z',
  sha: 'b'.repeat(40),
});
const base = {
  run: {
    event: 'pull_request',
    head_sha: SHA,
    head_repository: { full_name: REPO },
    run_attempt: 1,
  },
  repo: REPO,
  pr: {
    number: 7,
    draft: false,
    labels: [],
    head: { sha: SHA, repo: { full_name: REPO } },
    base: { ref: 'main' },
    state: 'open',
  },
  issueEvents: [],
  statuses: [],
  earlier: [],
  rerun: false,
};
const f = (filename: string, status = 'modified') => ({ filename, status });

describe('riskyDelta: does this push touch a path that needs review?', () => {
  it.each([
    'apps/api/src/services/billing/proration.ts',
    'apps/api/src/middleware/rbac.ts',
    'packages/cf-schema/migrations/store/0042_add_x.sql',
    '.github/workflows/ci.yml',
    'apps/api/wrangler.jsonc',
    'scripts/ci/merge-gate.sh',
    'apps/api/src/lib/inngest/functions/gold-rate-feed-fetch.ts', // it applies the rate (applyRates reprices)
  ])('%s is risky', file => {
    expect(riskyDelta([f(file)])).toBe(true);
  });
  it.each([
    'apps/admin/src/pages/Orders.tsx',
    'docs/plans/x.md',
    'apps/api/src/lib/inngest/functions/gold-rate-staleness-watch.ts',
  ])(
    '%s is not risky (fetching and watching the rate is not money, GOLD-FEED-NOT-MONEY-1222)',
    file => {
      expect(riskyDelta([f(file)])).toBe(false);
    }
  );
  it.each([
    'apps/api/src/services/billing/proration.ts',
    'packages/cf-schema/migrations/store/0042_add_x.sql',
    '.github/workflows/ci.yml',
    'scripts/ci/merge-gate.sh',
  ])('%s renamed to a harmless path is risky', previous_filename => {
    const renamed = { filename: 'docs/old.md', status: 'renamed', previous_filename };
    expect(riskyDelta([renamed])).toBe(true);
  });
  it('a rename between two harmless paths is not risky', () => {
    expect(
      riskyDelta([{ filename: 'docs/b.md', status: 'renamed', previous_filename: 'docs/a.md' }])
    ).toBe(false);
  });
  it('a deleted money file is risky, and an empty or truncated file list fails closed', () => {
    expect(riskyDelta([f('apps/api/src/services/billing/proration.ts', 'removed')])).toBe(true);
    expect(riskyDelta(null)).toBe(true);
  });
});

describe('priorHeadSha: the reviewed commit is never read from attacker-controlled text', () => {
  const A = 'a'.repeat(40);
  const EVIL = 'e'.repeat(40);
  const shas = new Set([A]);
  it('an exact title of one of the PR commits gives that commit', () => {
    expect(priorHeadSha(`AI review ${REPO} ${A}`, REPO, shas)).toBe(A);
  });
  it.each([
    ['a crafted title with the safe sha last', `AI review ${REPO} ${EVIL} ${A}`],
    ['a sha that is not in this PR', `AI review ${REPO} ${EVIL}`],
    ['a PR title posing as the run title', `fix: x AI review ${REPO} ${A}`],
    ['another repository', `AI review other/repo ${A}`],
    ['trailing text', `AI review ${REPO} ${A} please`],
    ['an upper-case or short sha', `AI review ${REPO} ${A.toUpperCase()}`],
  ])('%s matches nothing, so the delta stays risky', (_n, title) => {
    expect(priorHeadSha(title, REPO, shas)).toBeNull();
  });
  it('a sha that is not 40 hex is refused even when it is in the commit list', () => {
    expect(priorHeadSha(`AI review ${REPO} abc`, REPO, new Set(['abc']))).toBeNull();
    expect(
      priorHeadSha(`AI review ${REPO} ${'g'.repeat(40)}`, REPO, new Set(['g'.repeat(40)]))
    ).toBeNull();
  });
});

describe('carry-over looks at the changed paths, not only the labels', () => {
  it('a push with no risky path still carries the earlier verdict', () => {
    expect(decide({ ...base, prior: [job('success')], deltaRisky: false }).mode).toBe('pass');
  });
  it('a push that touches a risky path is reviewed even with no money/auth label', () => {
    expect(decide({ ...base, prior: [job('success')], deltaRisky: true }).mode).toBe('review');
    expect(decide({ ...base, prior: [job('failure')], deltaRisky: true }).mode).toBe('review');
  });
  it('a protected review is for one exact head: its pass is never carried to the next push', () => {
    const statuses = [
      { context: 'AI review', description: 'Verified protected review: exact-native-evidence' },
    ];
    expect(hadProtectedReview(statuses)).toBe(true);
    expect(hadProtectedReview([{ context: 'AI review', description: 'review running' }])).toBe(
      false
    );
    const next = { ...base, prior: [job('success')], deltaRisky: false };
    expect(decide({ ...next, priorProtected: true }).mode).toBe('review');
    // requested changes and exact evidence for THIS head still decide before anything is carried
    expect(decide({ ...next, evidence: { ok: false, reason: 'changes-requested' } }).mode).toBe(
      'fail'
    );
    expect(decide({ ...next, evidence: { ok: true, reason: 'x' } }).mode).toBe('protected');
  });
  it('an unknown delta (not computed) counts as risky, so a missing lookup never carries a pass', () => {
    expect(decide({ ...base, prior: [job('success')] }).mode).toBe('review');
  });
});
