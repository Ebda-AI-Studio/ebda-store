import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { isRisky, riskyPaths } from '../../.github/ai-review/risky-paths.mjs';

describe('ai-review classifier (fail closed: only docs, markdown and NEWLY ADDED tests are exempt)', () => {
  it('exempts markdown and docs/ whatever the status', () => {
    for (const p of ['README.md', 'docs/plans/x.md', 'docs/img/a.png'])
      for (const st of ['A', 'M', 'D']) expect(isRisky(p, st), `${st} ${p}`).toBe(false);
  });
  it('exempts a newly ADDED test file', () => {
    for (const p of [
      'apps/api/src/refunds/refund.test.ts',
      'apps/api/test/helpers.ts',
      'e2e/checkout.spec.ts',
    ])
      expect(isRisky(p, 'A'), p).toBe(false);
  });
  it("a MODIFIED, DELETED or unknown-status test is risky: this repo's safety guards are test files", () => {
    const guards = readdirSync('tests/unit').filter(f =>
      /^(across-stores-isolation|no-rls-bypass-in-runtime|no-raw-pii-in-logs)/.test(f)
    );
    expect(guards.length).toBeGreaterThan(0);
    for (const f of guards)
      for (const st of ['M', 'D', '?'])
        expect(isRisky(`tests/unit/${f}`, st), `${st} ${f}`).toBe(true);
  });
  it('requires review for data and money paths of this repo', () => {
    for (const p of [
      'packages/database/src/index.ts',
      'packages/database/prisma/schema.prisma',
      'apps/api/src/routes/order.routes.ts',
      'apps/api/src/services/order.service.ts',
      'apps/api/src/services/cross-store.service.ts',
    ])
      expect(isRisky(p, 'A'), p).toBe(true);
  });
  it('requires review for the gate itself and CI, so the gate cannot be edited to pass', () => {
    for (const p of [
      '.github/ai-review/review.mjs',
      '.github/ai-review/prompt.md',
      '.github/workflows/ai-review.yml',
      'scripts/ci/merge-gate.sh',
      'package.json',
    ])
      expect(isRisky(p, 'A'), p).toBe(true);
  });
  it('does not let a docs/ or test-looking name smuggle code through', () => {
    for (const p of ['docs/build.mjs', 'apps/api/src/contest.ts', 'apps/api/src/test-utils.ts'])
      expect(isRisky(p, 'A'), p).toBe(true);
  });
  it('parses git --name-status lines', () => {
    expect(riskyPaths(['A\tREADME.md', 'A\ta.test.ts', ''])).toEqual([]);
    expect(
      riskyPaths(['M\ttests/guard.test.ts', 'A\ttests/new.test.ts', 'A\tapps/api/src/x.ts'])
    ).toEqual(['tests/guard.test.ts', 'apps/api/src/x.ts']);
  });
  it('nothing cancels a running bot review: one run at a time per head, later events wait', () => {
    const wf = readFileSync('.github/workflows/ai-review.yml', 'utf8');
    expect(/^  group: (.*)$/m.exec(wf)?.[1] ?? '').toMatch(
      /github\.event\.workflow_run\.head_sha \}\}$/
    );
    expect(wf).toMatch(/^  cancel-in-progress: false$/m);
  });
  // forks: red until labelled is decided in target.mjs (tests/unit/pr-target-retired.test.ts); here: the jobs a fork reaches hold no secret
  it('the workflow: default-branch checkout, 400 KB fails, name-status, no secret outside the review job', () => {
    const wf = readFileSync('.github/workflows/ai-review.yml', 'utf8');
    const refs = [...wf.matchAll(/^ +ref: (.*)$/gm)].map(m => m[1]);
    expect(refs).toEqual(Array(4).fill('${{ github.event.repository.default_branch }}'));
    expect(wf).not.toMatch(/head -c/);
    expect(wf).toMatch(/-ge 400000/);
    expect(wf).toMatch(/git diff --name-status --no-renames/);
    const jobs = wf.slice(wf.indexOf('\njobs:'));
    const outside =
      jobs.slice(0, jobs.indexOf('\n  review:')) + jobs.slice(jobs.indexOf('\n  verdict:'));
    expect(outside).not.toMatch(/CLAUDE_CODE_OAUTH_TOKEN/);
    expect(outside).toMatch(/node \.github\/ai-review\/target\.mjs verdict/);
  });
  it('Ruling AI-REVIEW-LABEL-1: only a real critical verdict may remove ai-review-passed; refusal/infra paths leave labels alone', () => {
    const wf = readFileSync('.github/workflows/ai-review.yml', 'utf8');
    const removals = [...wf.matchAll(/--remove-label ai-review-passed/g)].map(m => m.index);
    const classify = wf.slice(wf.indexOf('  classify:'), wf.indexOf('  review:'));
    const sizeStep = wf.slice(
      wf.indexOf('- name: Build the diff'),
      wf.indexOf('- name: Review the diff')
    );
    expect(classify).not.toMatch(/remove-label ai-review-passed/);
    expect(sizeStep).not.toMatch(/--remove-label|--add-label|gh pr edit/);
    const review = wf.slice(wf.indexOf('\n  review:'), wf.indexOf('\n  verdict:'));
    // the review job's single removal is gated on the verdict output
    const step = review.slice(
      review.indexOf('- name: Drop ai-review-passed'),
      review.indexOf('- name: Label ai-review-passed')
    );
    expect(step).toMatch(/if: always\(\) && steps\.gate\.outputs\.verdict == 'critical'/);
    expect(step).toMatch(/--remove-label ai-review-passed/);
    // the only other removal is the fork step (fork PRs never get a bot review)
    expect(removals.length).toBe(2);
    const fork = wf.slice(wf.indexOf('- name: Fork PR'), wf.indexOf('- name: Publish the verdict'));
    expect(fork).toMatch(/if: needs\.target\.outputs\.drop_label == 'true'/);
    expect(fork).toMatch(/--remove-label ai-review-passed/);
    expect(readFileSync('.github/ai-review/review.mjs', 'utf8')).toMatch(/verdict=critical/);
  });
});
