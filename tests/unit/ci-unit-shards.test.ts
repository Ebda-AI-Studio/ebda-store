/**
 * UNIT-SHARDS-1: the PR unit job runs on 1, 2 or 3 runners by the number of selected tests (scripts/ci/pr-unit-select.mjs `unit_shards`).
 * Before, a PR selection of suite size ran on ONE runner (30 to 44 minutes, job limit 45) while three shards of the full suite took 12 to 17.
 * Pins: the thresholds, the workflow wiring (matrix, name, UNIT_SHARDS, --shard), and the roll-up `Unit Tests (affected)`, which must fail when
 * any shard fails, is cancelled or is missing, and must never read a skipped unit job as a pass when code changed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error - plain .mjs script, no type declarations
import * as sel from '../../scripts/ci/pr-unit-select.mjs';

const {
  shardCount,
  shardsFor,
  select,
  repoWideTests,
  listedRepoWideGuards,
  MAX_TESTS,
  SHARD_TWO_AT,
  SHARD_THREE_AT,
} = sel;
const ROOT = path.resolve(__dirname, '../..');
const ci = yaml.load(readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as any;
const none = () => [] as string[];

describe('shardCount follows the number of selected tests', () => {
  it.each([
    [0, 1],
    [1, 1],
    [SHARD_TWO_AT - 1, 1],
    [SHARD_TWO_AT, 2],
    [SHARD_THREE_AT - 1, 2],
    [SHARD_THREE_AT, 3],
    [900, 3],
    [10_000, 3],
  ])('%i selected -> %i shard(s)', (selected, shards) => expect(shardCount(selected)).toBe(shards));

  it('never 0 and never over 3, whatever it is given (an empty matrix would skip the job)', () => {
    for (const bad of [undefined, null, NaN, -5, Infinity]) {
      const n = shardCount(bad as number);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(3);
    }
  });

  it('the thresholds are ordered and inside what the selector can produce', () => {
    expect(SHARD_TWO_AT).toBeLessThan(SHARD_THREE_AT);
    expect(SHARD_TWO_AT).toBeGreaterThan(0);
  });
});

describe('select reports how many tests it chose', () => {
  it('related: counts the referencing tests plus the repo-wide guards', () => {
    const refs = () => ['tests/unit/a.test.ts', 'tests/unit/b.test.ts'];
    const wide = () => ['tests/unit/guard.test.ts'];
    const r = select(['apps/api/src/x.ts'], refs, undefined, wide);
    expect(r.mode).toBe('related');
    expect(r.selected).toBe(3);
  });

  it('full is always 3 shards, whatever the count (401 or 939 referencing tests run the same paths)', () => {
    for (const n of [MAX_TESTS + 1, MAX_TESTS + 250, 939]) {
      const many = () => Array.from({ length: n }, (_, i) => `tests/unit/t${i}.test.ts`);
      const r = select(['apps/api/src/x.ts'], many);
      expect(r.mode).toBe('full');
      expect(shardsFor(r)).toBe(3);
    }
  });

  it('a docs-only diff counts its guards and runs on one shard', () => {
    const r = select(['docs/readme.md'], none, undefined, () => ['tests/unit/guard.test.ts']);
    expect(r.selected).toBe(1);
    expect(shardsFor(r)).toBe(1);
  });

  it('a docs-only diff gets the small set main ran (core + narrow scanners), a code diff gets every scanner', () => {
    const docs = repoWideTests(['docs/readme.md'], true);
    const code = repoWideTests(['apps/web/src/lib/x.ts'], false);
    const listed = listedRepoWideGuards();
    const core = listedRepoWideGuards(undefined, true);
    expect(core.length).toBeGreaterThan(0);
    expect(core.length).toBeLessThan(listed.length / 5);
    for (const f of core) expect(docs).toContain(f);
    expect(docs.length).toBeLessThan(100); // main ran 53 for a one-line docs change
    for (const f of listed) expect(code).toContain(f);
    expect(code.length).toBeGreaterThan(docs.length + 200);
  });

  it('the core ends at the marker line, and a file without a marker is all core', () => {
    const text = 'a.test.ts\n# == every other scanner (x)\nb.test.ts\n';
    expect(listedRepoWideGuards(() => text, true)).toEqual(['a.test.ts']);
    expect(listedRepoWideGuards(() => text, false)).toEqual(['a.test.ts', 'b.test.ts']);
    expect(listedRepoWideGuards(() => 'a.test.ts\nb.test.ts\n', true)).toEqual([
      'a.test.ts',
      'b.test.ts',
    ]);
  });

  it('the script prints unit_shards, and an unreadable diff fails closed to the full run on one counted shard', () => {
    const r = spawnSync('node', ['scripts/ci/pr-unit-select.mjs', '--base', 'not-a-sha'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(r.stdout).toContain('unit_mode=full');
    expect(r.stdout).toMatch(/^unit_shards=3$/m);
    expect(r.stdout).toMatch(/^unit_selected=\d+$/m);
  });
});

describe('workflow wiring', () => {
  const step = ci.jobs.unit.steps.find((s: any) =>
    String(s.run).includes('vitest run $UNIT_PATHS')
  );
  const count = (v: unknown) =>
    String(v)
      .replace(/^\$\{\{\s*/, '')
      .replace(/\s*\}\}$/, '');

  it('changes exposes unit_shards from the selector', () => {
    expect(ci.jobs.changes.outputs.unit_shards).toContain('steps.unit-select.outputs.unit_shards');
  });

  it('the name, the matrix, UNIT_SHARDS and the roll-up all read the same shard count', () => {
    const expr =
      "(needs.changes.outputs.all == 'true' && needs.changes.outputs.unit_mode != 'related') && '3' || needs.changes.outputs.unit_shards";
    expect(String(ci.jobs.unit.name)).toContain(expr);
    expect(String(ci.jobs.unit.strategy.matrix.shard)).toContain(expr);
    expect(String(step.env.UNIT_SHARDS)).toContain(expr);
    const gate = ci.jobs['unit-gate'].steps[0];
    expect(String(gate.env.EXPECTED_SHARDS)).toContain(expr);
    expect(count(step.env.UNIT_SHARDS)).toBe(count(gate.env.EXPECTED_SHARDS));
  });

  it('related mode passes its shard to vitest, and the list is still read as an array', () => {
    expect(step.run).toContain(
      'vitest related --run "${related[@]}" --shard=${{ matrix.shard }}/$UNIT_SHARDS'
    );
  });

  it('the job limit is not raised', () => {
    expect(String(ci.jobs.unit['timeout-minutes'])).toContain('45');
    expect(String(ci.jobs.unit['timeout-minutes'])).not.toMatch(/\b(60|75|90)\b.*:.*45/);
  });

  it('steps that run on shard 1 only still say so (they run once)', () => {
    const once = ci.jobs.unit.steps.filter((s: any) =>
      String(s.if ?? '').includes('matrix.shard == 1')
    );
    expect(once.map((s: any) => s.name)).toEqual(
      expect.arrayContaining([
        'Editor matrix check',
        'Run status worker tests',
        'Run accounts worker tests',
        'Run prisma-lite Durable Object tests',
      ])
    );
  });
});

describe('the roll-up Unit Tests (affected), run for real with a fake gh that applies the real jq filter to a jobs JSON', () => {
  const gate = ci.jobs['unit-gate'].steps[0];
  const hasJq = spawnSync('jq', ['--version']).status === 0;
  const dir = mkdtempSync(path.join(tmpdir(), 'unit-gate-'));
  const job = (name: string, conclusion: string) => ({ name, conclusion });
  const shards = (n: number, conclusions: string[] = []) =>
    Array.from({ length: n }, (_, i) =>
      job(`Unit shard ${i + 1}/${n} (affected)`, conclusions[i] ?? 'success')
    );
  const other = [
    job('Lint', 'success'),
    job('Unit Tests (affected)', 'in_progress'),
    job('Unit shard ${{ matrix.shard }}/3', 'skipped'), // the unrendered name of a skipped job
  ];

  /** pages[i] is the jobs JSON `gh` returns on its (i+1)th call; the last one repeats. */
  const run = (env: Record<string, string>, pages: unknown[][], runScript: string = gate.run) => {
    for (const f of readdirSync(dir)) if (f.startsWith('jobs-')) rmSync(path.join(dir, f));
    pages.forEach((jobs, i) =>
      writeFileSync(path.join(dir, `jobs-${i + 1}.json`), JSON.stringify({ jobs }))
    );
    writeFileSync(path.join(dir, 'calls'), '0');
    // gh api --paginate <url> --jq <filter>: apply <filter> to the n-th jobs page with the real jq
    writeFileSync(
      path.join(dir, 'gh'),
      `#!/bin/bash
n=$(( $(cat "${dir}/calls") + 1 )); echo $n > "${dir}/calls"
f="${dir}/jobs-$n.json"; [ -f "$f" ] || f="${dir}/jobs-${pages.length}.json"
while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && { filter="$2"; break; }; shift; done
jq -r "$filter" "$f"
`
    );
    chmodSync(path.join(dir, 'gh'), 0o755);
    const r = spawnSync('bash', ['-e', '-c', runScript], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        REPO: 'o/r',
        RUN_ID: '1',
        GH_TOKEN: 'x',
        RETRY_SLEEP: '0',
        ...env,
      },
    });
    return {
      code: r.status,
      out: r.stdout + r.stderr,
      calls: Number(readFileSync(path.join(dir, 'calls'), 'utf8')),
    };
  };
  const base = { CHANGES: 'success', UNIT: 'success', CODE: 'true', EXPECTED_SHARDS: '3' };

  it.skipIf(!hasJq)('passes when every expected shard passed (1, 2 and 3 shards)', () => {
    for (const n of [1, 2, 3])
      expect(run({ ...base, EXPECTED_SHARDS: String(n) }, [[...other, ...shards(n)]]).code).toBe(0);
  });

  it.skipIf(!hasJq)(
    'a 2-shard run (a related run of about 240 referencing tests plus the repo-wide guards) counts exactly 2: both must have passed',
    () => {
      const two = { ...base, EXPECTED_SHARDS: '2' };
      expect(run(two, [[...other, ...shards(2)]]).code).toBe(0);
      // one of the two failed: 1 found
      const r = run(two, [[...other, ...shards(2, ['success', 'failure'])]]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('expected 2 passed unit shards, found 1');
      // only one of two ran (a missing shard), or the jobs are the 3-shard names: neither is a 2-shard pass
      expect(run(two, [[...other, job('Unit shard 1/2 (affected)', 'success')]]).code).toBe(1);
      expect(run(two, [[...other, ...shards(3)]]).code).toBe(1);
    }
  );

  it.skipIf(!hasJq)(
    'does not count shards of another count, a failed shard or an unrendered name',
    () => {
      // 3 expected, a 1/1 job is not one of them
      expect(run(base, [[...other, ...shards(1)]]).code).toBe(1);
      // one of three failed
      const r = run(base, [[...other, ...shards(3, ['success', 'failure', 'success'])]]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('expected 3 passed unit shards, found 2');
      // none at all
      expect(run(base, [other]).code).toBe(1);
    }
  );

  it.skipIf(!hasJq)('breaking the job-name pattern in the roll-up turns it red', () => {
    const broken = String(gate.run).replace('Unit shard [0-9]+/', 'Unit shards [0-9]+/');
    expect(broken).not.toBe(gate.run);
    expect(run(base, [[...other, ...shards(3)]], broken).code).toBe(1);
    expect(run(base, [[...other, ...shards(3)]]).code).toBe(0);
  });

  it.skipIf(!hasJq)(
    'retries: a shard whose conclusion is not visible yet does not turn it red',
    () => {
      const late = shards(3, ['success', 'success', 'in_progress']);
      const r = run(base, [
        [...other, ...late],
        [...other, ...shards(3)],
      ]);
      expect(r.code).toBe(0);
      expect(r.calls).toBe(2);
      // still short after every attempt: red, after 4 calls
      const never = run(base, [[...other, ...late]]);
      expect(never.code).toBe(1);
      expect(never.calls).toBe(4);
    }
  );

  it.each(['failure', 'cancelled'])('fails when the unit job is %s (any shard failed)', unit => {
    expect(run({ ...base, UNIT: unit }, [[...shards(3)]]).code).toBe(1);
  });

  it('a skipped unit job is a pass only when no code changed', () => {
    expect(run({ ...base, UNIT: 'skipped', CODE: 'false' }, [[]]).code).toBe(0);
    expect(run({ ...base, UNIT: 'skipped', CODE: 'true' }, [[]]).code).toBe(1);
    expect(run({ ...base, UNIT: 'skipped', CODE: '' }, [[]]).code).toBe(0);
  });

  it('fails when the affected paths could not be computed', () => {
    expect(run({ ...base, CHANGES: 'failure' }, [[...shards(3)]]).code).toBe(1);
  });

  it('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});

describe('the thresholds match the measured runs', () => {
  it('related selections (referencing + repo-wide) stay on one runner until 600, as the runs seen so far did', () => {
    expect(shardCount(337)).toBe(1); // run 49971357880: 337 files ran in 526 s
    expect(shardCount(599)).toBe(1);
    expect(shardCount(600)).toBe(2);
    expect(shardCount(799)).toBe(2);
    expect(shardCount(800)).toBe(3);
  });
});

describe('a full run is the whole suite', () => {
  it.each([
    ['a lockfile change', ['package-lock.json']],
    ['a root config change', ['vitest.shared.ts']],
    ['an empty diff', ['']],
  ])('%s -> 3 shards, never 1', (_n, files) => {
    const r = select(files, none);
    expect(r.mode).toBe('full');
    expect(shardsFor(r)).toBe(3);
  });
  it('a related run takes the count from its selection', () => {
    expect(shardsFor({ mode: 'related', files: [], selected: 0 })).toBe(1);
    expect(shardsFor({ mode: 'related', files: [], selected: 700 })).toBe(2);
    expect(shardsFor({ mode: 'full', files: [], selected: 450 })).toBe(3);
  });
});
