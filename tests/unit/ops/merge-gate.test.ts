import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorkflow, requiredChecks } from '../../../scripts/ci/merge-gate-required.mjs';
// @ts-expect-error plain .mjs without types
import { CONTEXT } from '../../../.github/ai-review/target.mjs';

const ROOT = join(__dirname, '../../..');
const GATE = join(ROOT, 'scripts/ci/merge-gate.sh');
const WF = join(ROOT, '.github/workflows');
const REQ = [
  // Ruling PR-TARGET-1: the review, its request and the three PR quality checks; an absent one keeps the gate waiting, never green
  'AI review',
  'AI review request',
  'Capability baselines',
  'PR body sections',
  'Slop baselines',
  'API Worker boots on workerd',
  'App builds (affected)',
  'Deploy workflow changes need the deploy-change label',
  'Detect affected workspaces',
  // Decision 8 (D07-021): the expand-only migration guard, a required check on every PR (.github/workflows/migration-guard.yml)
  'Expand-only migrations (Decision 8)',
  'Repo guards',
  'Scan for leaked secrets',
  // MERGE-QUEUE-1 part B: always reports on a pull request (skip=false at once), so the drain waits for it like any always-on check
  'Tested tree check',
  'Unit Tests (affected)',
];
// The gate is bounded by POLL COUNT here, never by wall clock: under host load a wall-clock budget made merge
// cases refuse (240 s runs at load 22). Merge cases need 3 polls; waiting cases give up after MAX_POLLS.
const MAX_POLLS = 8;
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';

type Check = {
  name: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string;
  completedAt?: string;
};
const run = (
  checks: Check[],
  over: {
    head?: string;
    mergeable?: string;
    want?: string;
    polls?: string;
    derive?: boolean;
  } = {}
) => {
  const dir = mkdtempSync(join(tmpdir(), 'mg-'));
  const view = join(dir, 'view.json');
  writeFileSync(
    view,
    JSON.stringify({
      ...(over.state ? { state: over.state } : {}),
      headRefOid: over.head ?? SHA,
      mergeable: over.mergeable ?? 'MERGEABLE',
      statusCheckRollup: checks.map(c => ({
        __typename: 'CheckRun',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        ...c,
      })),
    })
  );
  const merged = join(dir, 'merged');
  const r = spawnSync(
    'bash',
    [
      GATE,
      '1',
      over.want ?? SHA.slice(0, 9),
      '--polls',
      over.polls ?? '3',
      '--interval',
      '0',
      '--dry-run',
    ],
    {
      env: {
        ...process.env,
        MERGE_GATE_VIEW_CMD: `cat ${view}`,
        MERGE_GATE_SKIP_RED_MAIN: '1', // no-network seam: opt out of the red-main probe explicitly
        // derive: the gate derives the list from the real workflows itself, as it does in production
        ...(over.derive ? {} : { MERGE_GATE_REQUIRED_JSON: JSON.stringify(REQ) }),
        MERGE_GATE_MAX_WAIT_S: '86400',
        MERGE_GATE_MAX_TICKS: String(MAX_POLLS),
      },
      encoding: 'utf8',
    }
  );
  // second run WITHOUT --dry-run through the merge seam, to prove the real merge call happens (and only when green)
  const r2 = spawnSync(
    'bash',
    [GATE, '1', over.want ?? SHA.slice(0, 9), '--polls', over.polls ?? '3', '--interval', '0'],
    {
      env: {
        ...process.env,
        MERGE_GATE_VIEW_CMD: `cat ${view}`,
        MERGE_GATE_SKIP_RED_MAIN: '1', // no-network seam: opt out of the red-main probe explicitly
        // derive: the gate derives the list from the real workflows itself, as it does in production
        ...(over.derive ? {} : { MERGE_GATE_REQUIRED_JSON: JSON.stringify(REQ) }),
        MERGE_GATE_MAX_WAIT_S: '86400',
        MERGE_GATE_MAX_TICKS: String(MAX_POLLS),
        MERGE_GATE_MERGE_CMD: `echo "$sha" > ${merged}`,
      },
      encoding: 'utf8',
    }
  );
  return {
    dry: r,
    status: r2.status,
    out: r2.stdout + r2.stderr,
    merged: existsSync(merged) ? readFileSync(merged, 'utf8').trim() : null,
  };
};
const green = REQ.map(name => ({ name }));

describe('merge-gate.sh default merge step (main has a merge queue)', () => {
  it('with MERGE_GATE_MERGE_CMD unset the wrapper ENQUEUES pinned to the verified head (never gh pr merge)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mg-enq-'));
    const view = join(dir, 'view.json');
    writeFileSync(
      view,
      JSON.stringify({
        headRefOid: SHA,
        mergeable: 'MERGEABLE',
        statusCheckRollup: REQ.map(name => ({
          __typename: 'CheckRun',
          name,
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
        })),
      })
    );
    const log = join(dir, 'gh.log');
    const stub = join(dir, 'gh-stub.sh');
    writeFileSync(
      stub,
      `#!/usr/bin/env bash\necho "$@" >> ${log}\n[ "$1" = pr ] && echo NODEID\nexit 0\n`,
      { mode: 0o755 }
    );
    const env = {
      ...process.env,
      MERGE_GATE_VIEW_CMD: `cat ${view}`,
      MERGE_GATE_SKIP_RED_MAIN: '1',
    } as Record<string, string>;
    delete env.MERGE_GATE_MERGE_CMD;
    const r = spawnSync(
      'bash',
      [GATE, '7', SHA, '--polls', '3', '--interval', '0', '--repo', 'o/r'],
      {
        env: {
          ...env,
          MERGE_GATE_REQUIRED_JSON: JSON.stringify(REQ),
          MERGE_GATE_MAX_WAIT_S: '86400',
          MERGE_GATE_MAX_TICKS: String(MAX_POLLS),
          MERGE_QUEUE_GH: stub,
        },
        encoding: 'utf8',
      }
    );
    const calls = readFileSync(log, 'utf8');
    expect(r.status).toBe(0);
    expect(calls).toContain('enqueuePullRequest');
    expect(calls).toContain(`oid=${SHA}`);
    expect(calls).not.toContain('pr merge');
  });
});

describe('merge-gate.sh', () => {
  it('no checks at all -> refuses (never merges "nothing reported yet")', () => {
    const r = run([]);
    expect(r.status).toBe(2);
    expect(r.merged).toBeNull();
    expect(r.out).toContain('no checks have reported yet');
  });
  it('a queued / in-progress check -> refuses', () => {
    const r = run([
      ...green,
      { name: 'Unit Tests (affected)', status: 'QUEUED', conclusion: null },
    ]);
    expect(r.status).toBe(2);
    expect(r.merged).toBeNull();
    expect(r.out).toContain('Unit Tests (affected)');
  });
  it('a failed required check -> refuses at once (exit 1)', () => {
    const r = run(green.map(c => (c.name === 'Repo guards' ? { ...c, conclusion: 'FAILURE' } : c)));
    expect(r.status).toBe(1);
    expect(r.merged).toBeNull();
    expect(r.out).toContain('failing check(s): Repo guards');
  });
  it('a failed non-required check -> refuses too (any failure blocks)', () => {
    const r = run([...green, { name: 'Lint', conclusion: 'FAILURE' }]);
    expect(r.status).toBe(1);
    expect(r.merged).toBeNull();
  });
  it('a required check that is SKIPPED (no explicit SUCCESS) -> refuses', () => {
    const r = run(green.map(c => (c.name === 'Repo guards' ? { ...c, conclusion: 'SKIPPED' } : c)));
    expect(r.status).toBe(2);
    expect(r.merged).toBeNull();
    expect(r.out).toContain('without an explicit SUCCESS: Repo guards');
  });
  it('a docs-only PR (the path-filtered blast-radius check never reports) -> merges on the derived list', () => {
    expect(requiredChecks(WF)).not.toContain('blast-radius');
    const r = run(green, { derive: true });
    expect(r.status).toBe(0);
    expect(r.merged).not.toBeNull();
  });
  it('a ready PR whose AI review never started, or whose only request is the one skipped as a draft, waits (derived list)', () => {
    const without = run(
      green.filter(c => c.name !== 'AI review'),
      { derive: true }
    );
    expect(without.status).toBe(2);
    expect(without.merged).toBeNull();
    expect(without.out).toContain('without an explicit SUCCESS: AI review');
    const draft = run(
      green.map(c => (c.name === 'AI review request' ? { ...c, conclusion: 'SKIPPED' } : c)),
      { derive: true }
    );
    expect(draft.merged).toBeNull();
    expect(draft.out).toContain('without an explicit SUCCESS: AI review request');
  });
  it('blast-radius, when it does run and FAILS, still refuses (not required is not ignored)', () => {
    const r = run([...green, { name: 'blast-radius', conclusion: 'FAILURE' }]);
    expect(r.status).toBe(1);
    expect(r.merged).toBeNull();
  });
  it('an OLD failed run of a check followed by a NEWER passing run of the same name -> merges (latest run wins)', () => {
    const r = run([
      {
        name: 'Deploy workflow changes need the deploy-change label',
        conclusion: 'FAILURE',
        startedAt: '2026-10-29T10:00:00Z',
        completedAt: '2026-10-29T10:01:00Z',
      },
      ...green.filter(c => c.name !== 'Deploy workflow changes need the deploy-change label'),
      {
        name: 'Deploy workflow changes need the deploy-change label',
        conclusion: 'SUCCESS',
        startedAt: '2026-10-29T10:30:00Z',
        completedAt: '2026-10-29T10:31:00Z',
      },
    ]);
    expect(r.status).toBe(0);
    expect(r.merged).toBe(SHA);
  });
  it('the latest run wins whatever order the rollup lists them in', () => {
    const r = run(
      [
        ...green,
        {
          name: 'Repo guards',
          conclusion: 'FAILURE',
          startedAt: '2026-10-29T10:00:00Z',
          completedAt: '2026-10-29T10:01:00Z',
        },
      ].map(c =>
        c.name === 'Repo guards' && !c.startedAt ? { ...c, startedAt: '2026-10-29T11:00:00Z' } : c
      )
    );
    expect(r.status).toBe(0);
  });
  it('a NEWER failed run after an older passing run of the same name -> still refuses', () => {
    const r = run([
      ...green.filter(c => c.name !== 'Repo guards'),
      {
        name: 'Repo guards',
        conclusion: 'SUCCESS',
        startedAt: '2026-10-29T10:00:00Z',
        completedAt: '2026-10-29T10:01:00Z',
      },
      {
        name: 'Repo guards',
        conclusion: 'FAILURE',
        startedAt: '2026-10-29T10:30:00Z',
        completedAt: '2026-10-29T10:31:00Z',
      },
    ]);
    expect(r.status).toBe(1);
    expect(r.merged).toBeNull();
    expect(r.out).toContain('failing check(s): Repo guards');
  });
  it('a newer in-progress rerun after an old failure -> waits, never merges', () => {
    const r = run([
      ...green.filter(c => c.name !== 'Repo guards'),
      {
        name: 'Repo guards',
        conclusion: 'FAILURE',
        startedAt: '2026-10-29T10:00:00Z',
        completedAt: '2026-10-29T10:01:00Z',
      },
      {
        name: 'Repo guards',
        status: 'IN_PROGRESS',
        conclusion: null,
        startedAt: '2026-10-29T10:30:00Z',
      },
    ]);
    expect(r.status).toBe(2);
    expect(r.merged).toBeNull();
  });
  it('PR already MERGED by someone else -> exit 0 "already merged", never polls to the deadline, never merges again', () => {
    const r = run([], { state: 'MERGED' });
    expect(r.status).toBe(0);
    expect(r.out).toContain('already merged');
    expect(r.merged).toBeNull();
  });
  it('PR CLOSED without merging -> refuses at once (non-zero), no merge', () => {
    const r = run(green, { state: 'CLOSED' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('closed without merging');
    expect(r.merged).toBeNull();
  });
  it('head moved since review -> refuses at once', () => {
    const r = run(green, { head: 'ffffff1234567890ffffff1234567890ffffff12' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('head moved');
    expect(r.merged).toBeNull();
  });
  it('mergeable UNKNOWN or CONFLICTING -> does not merge', () => {
    expect(run(green, { mergeable: 'UNKNOWN' }).merged).toBeNull();
    expect(run(green, { mergeable: 'CONFLICTING' }).merged).toBeNull();
  });
  it('optional skipped checks are fine: all required SUCCESS + skipped others -> merges at the pinned sha', () => {
    const r = run([
      ...green,
      { name: 'Lint', conclusion: 'SKIPPED' },
      { name: 'Mutation tests', conclusion: 'NEUTRAL' },
    ]);
    expect(r.status).toBe(0);
    expect(r.merged).toBe(SHA);
    expect(r.out).toContain('green poll 3/3');
    expect(r.dry.stdout).toContain('DRY RUN');
  });
  it('needs the full streak: --polls 3 does not merge on the first green poll', () => {
    const r = run(green);
    expect(r.out.match(/green poll/g)?.length).toBe(3);
  });
});

describe('a PR that edits the review gate needs a controller stamp (Ruling PR-TARGET-1)', () => {
  const stamp = (over = {}) => ({
    context: 'controller/review',
    state: 'success',
    created_at: '2026-12-08T10:00:00Z',
    creator: { login: 'voidengineer-911' },
    ...over,
  });
  const gate = (files: string, statuses: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), 'mg-edit-'));
    try {
      const view = {
        headRefOid: SHA,
        mergeable: 'MERGEABLE',
        statusCheckRollup: REQ.map(name => ({
          __typename: 'CheckRun',
          name,
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
        })),
      };
      writeFileSync(join(dir, 'view.json'), JSON.stringify(view));
      writeFileSync(join(dir, 'files'), files);
      writeFileSync(join(dir, 'statuses.json'), JSON.stringify(statuses));
      return spawnSync('bash', [GATE, '1', SHA, '--polls', '1', '--interval', '0', '--dry-run'], {
        env: {
          ...process.env,
          MERGE_GATE_VIEW_CMD: `cat ${join(dir, 'view.json')}`,
          MERGE_GATE_SKIP_RED_MAIN: '1',
          MERGE_GATE_GATE_FILES_CMD: `cat ${join(dir, 'files')}`,
          MERGE_GATE_STATUSES_CMD: `cat ${join(dir, 'statuses.json')}`,
          MERGE_GATE_MAX_TICKS: '2',
        },
        encoding: 'utf8',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it.each([
    '.github/workflows/pr-quality.yml',
    '.github/workflows/ai-review.yml',
    '.github/workflows/ai-review-request.yml',
    '.github/pr-quality/slop-guard.mjs',
    '.github/ai-review/prompt.md',
    'scripts/ci/merge-gate.sh',
    'scripts/ci/pr-quality-on-head.mjs',
    // every workflow file needs the stamp, ci.yml and new ones included
    '.github/workflows/ci.yml',
    '.github/workflows/a-new-one.yaml',
    '.github/actions/npm-ci/action.yml',
    '.pr-quality.json',
    'scripts/foundation/merge-gate.sh',
    'scripts/foundation/merge-gate-required.mjs',
    'scripts/foundation/protected-provenance-policy.mjs',
    'scripts/ci/protected-review.mjs',
    'scripts/ci/review-policy-github.mjs',
    'scripts/ci/review-provenance.mjs',
    'scripts/ci/test-native-review-target.mjs',
    'scripts/ci/test-review-policy-github.mjs',
    'scripts/ci/test-review-provenance.mjs',
    'tests/unit/review-provenance-ci.test.ts',
    'scripts/ci/merge-gate-required.mjs',
    'scripts/ci/merge-queue-gate.mjs',
    'scripts/ci/merge-queue-enqueue.sh',
    'scripts/ci/mq-scope.mjs',
    'scripts/ci/guard-marks.mjs',
    'scripts/ci/changed-tests-run.mjs',
    'scripts/ci/tested-tree.mjs',
    'scripts/ci-affected.mjs',
    'tests/unit/ops/merge-gate.test.ts',
    'tests/unit/pr-target-retired.test.ts',
    'tests/unit/review-gate-api.test.ts',
    'tests/unit/merge-queue-gate.test.ts',
    'tests/unit/ai-review-size-stamp.test.mjs',
  ])('%s without a stamp is refused although every check is green', file => {
    const r = gate(`apps/web/src/x.ts\n${file}\n`, []);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(file);
  });
  it('passes with the stamp; a stamp by someone else or a newer red one does not count', () => {
    const file = '.github/workflows/pr-quality.yml\n';
    expect(gate(file, [stamp()]).status).toBe(0);
    expect(gate(file, [stamp({ creator: { login: 'github-actions[bot]' } })]).status).toBe(1);
    const red = stamp({ state: 'failure', created_at: '2026-12-08T11:00:00Z' });
    expect(gate(file, [stamp(), red]).status).toBe(1);
  });
  it('ordinary PRs need no stamp: product code, its tests, docs, baselines, budgets', () => {
    const ordinary = [
      'apps/web/src/x.ts',
      'apps/api/src/.github/x.ts',
      'tests/unit/order-id-gate.test.ts',
      'docs/ebda/ci.md',
      'package-lock.json',
      '.pr-quality-baseline.json', // may only shrink, judged by the base branch's guard
      'scripts/ci/worker-startup-budget.json',
    ];
    expect(gate(`${ordinary.join('\n')}\n`, []).status).toBe(0);
  });
  it('an unreadable or cut file list is never "no gate file"', () => {
    expect(gate('', [stamp()]).status).toBe(2);
    const many = Array.from({ length: 3000 }, (_, i) => `apps/web/src/${i}.ts`).join('\n');
    expect(gate(many, []).status).toBe(1);
    expect(gate(many, [stamp()]).status).toBe(0);
  });
});

describe('merge-gate.sh safety rails in the script itself', () => {
  it('scripts/ci/merge-gate.sh only supplies the Store defaults and hands over to the vendored gate', () => {
    const wrapper = readFileSync(GATE, 'utf8');
    expect(wrapper).toContain('exec bash "$here/../foundation/merge-gate.sh" "$@"');
    expect(wrapper).toContain('--repo Ebda-AI-Studio/ebda-store');
    expect(wrapper).not.toContain('gh pr merge');
  });
  it('the real merge is pinned to the evaluated commit: no queue deletes the branch, a queue never does and never re-reads the head', () => {
    // F10: scripts/ci/merge-gate.sh is a thin wrapper; the gate itself is the vendored foundation script (v0.4.16: merge-queue aware, FDN #327/#328)
    const src = readFileSync(join(ROOT, 'scripts/foundation/merge-gate.sh'), 'utf8');
    // no merge queue: the configured method ("--$m"), --delete-branch, pinned to the evaluated sha
    expect(src).toContain('"--$m" --delete-branch --match-head-commit "$sha"');
    // merge queue: pinned to the evaluated FULL sha, never --delete-branch (GitHub refuses it on a queue repo)
    expect(src).toContain('full="$sha"');
    expect(src).toContain('"--$m" --match-head-commit "$full"');
    expect(src).not.toMatch(/gh pr merge[^\n]*"\$full"[^\n]*--delete-branch/);
    // nothing between the evaluated read and the merge re-reads the head of the PR
    const body = src.slice(
      src.indexOf('merge_pr()'),
      src.indexOf('merge-gate: PR $pr was NOT confirmed')
    );
    expect(body).not.toMatch(/headRefOid|pr view/);
  });
});

describe('merge-gate-required.mjs: the required list is derived, so it cannot drift', () => {
  it('derives exactly the always-on PR checks of the real workflows', () => {
    expect(requiredChecks(WF)).toEqual([...REQ].sort());
  });
  it('every name is a real job in a workflow that runs on pull_request, or the status the review writes', () => {
    const names = new Set<string>([CONTEXT]);
    for (const f of readdirSync(WF).filter(f => f.endsWith('.yml'))) {
      const { onPr, jobs } = parseWorkflow(readFileSync(join(WF, f), 'utf8'));
      if (onPr)
        for (const j of Object.values<{ name: string | null; id: string }>(jobs))
          names.add(j.name ?? j.id);
    }
    for (const n of requiredChecks(WF)) expect(names.has(n)).toBe(true);
  });
  it('a conditional job (gated on the affected-workspace outputs) is NOT required; an always-on one is', () => {
    const wf = `on:\n  pull_request:\njobs:\n  a:\n    name: Always\n    if: github.event_name == 'pull_request'\n  b:\n    name: Cond\n    needs: [a]\n    if: needs.a.outputs.x != ''\n  c:\n    name: Dependent\n    needs: [b]\n`;
    const { jobs } = parseWorkflow(wf);
    expect(jobs.a.name).toBe('Always');
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    writeFileSync(join(dir, 'x.yml'), wf);
    expect(requiredChecks(dir)).toEqual(['Always']);
  });
  it('a workflow whose pull_request trigger is path-filtered contributes nothing: a PR outside the filter never gets its check', () => {
    for (const filter of [
      "    paths-ignore: ['docs/**', '*.md']",
      "    paths:\n      - 'apps/**'",
    ]) {
      const wf = `on:\n  pull_request:\n    branches: [main]\n${filter}\n  workflow_dispatch:\njobs:\n  a:\n    name: Filtered\n`;
      expect(parseWorkflow(wf).prPathFiltered).toBe(true);
      const dir = mkdtempSync(join(tmpdir(), 'wf-'));
      writeFileSync(join(dir, 'x.yml'), wf);
      expect(requiredChecks(dir)).toEqual([]);
    }
  });
  it('a path filter on push only does NOT drop the workflow: its jobs still run on every PR and stay required', () => {
    const wf = `on:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\n    paths:\n      - 'apps/**'\njobs:\n  a:\n    name: EveryPr\n`;
    expect(parseWorkflow(wf).prPathFiltered).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    writeFileSync(join(dir, 'x.yml'), wf);
    expect(requiredChecks(dir)).toEqual(['EveryPr']);
  });
  it('the real blast-radius workflow is path-filtered on pull_request, the real ci workflow is not', () => {
    expect(parseWorkflow(readFileSync(join(WF, 'blast-radius.yml'), 'utf8')).prPathFiltered).toBe(
      true
    );
    expect(parseWorkflow(readFileSync(join(WF, 'ci.yml'), 'utf8')).prPathFiltered).toBe(false);
  });
  it('a workflow that does not run on pull_request contributes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    writeFileSync(join(dir, 'x.yml'), `on:\n  push:\njobs:\n  a:\n    name: PushOnly\n`);
    expect(requiredChecks(dir)).toEqual([]);
  });
});
