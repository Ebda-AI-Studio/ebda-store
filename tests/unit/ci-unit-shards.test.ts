/**
 * UNIT-SHARDS-1: the PR unit job runs on 1, 2 or 3 runners by the number of selected tests (scripts/ci/pr-unit-select.mjs `unit_shards`).
 * Before, a PR selection of suite size ran on ONE runner (30 to 44 minutes, job limit 45) while three shards of the full suite took 12 to 17.
 * Pins: the thresholds, the workflow wiring (matrix, name, UNIT_SHARDS, --shard), and the roll-up `Unit Tests (affected)`, which must fail when
 * any shard fails, is cancelled or is missing, and must never read a skipped unit job as a pass when code changed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error - plain .mjs script, no type declarations
import * as sel from '../../scripts/ci/pr-unit-select.mjs';

const { shardCount, shardsFor, select, MAX_TESTS, SHARD_TWO_AT, SHARD_THREE_AT } = sel;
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
  it('related: counts the referencing tests only (the repo-wide guards, about 55 s in all, come on top)', () => {
    const refs = () => ['tests/unit/a.test.ts', 'tests/unit/b.test.ts'];
    const wide = () => ['tests/unit/guard.test.ts'];
    const r = select(['apps/api/src/x.ts'], refs, undefined, wide);
    expect(r.mode).toBe('related');
    expect(r.selected).toBe(2);
  });

  it('a suite-sized selection (over MAX_TESTS referencing tests) is full, counted, and gets 3 shards', () => {
    const many = () =>
      Array.from({ length: MAX_TESTS + 250 }, (_, i) => `tests/unit/t${i}.test.ts`);
    const r = select(['apps/api/src/x.ts'], many);
    expect(r.mode).toBe('full');
    expect(r.selected).toBe(MAX_TESTS + 250);
    expect(shardCount(r.selected)).toBe(3);
  });

  it('a docs-only diff selects only the repo-wide guards and runs on one shard', () => {
    const r = select(['docs/readme.md'], none, undefined, () => ['tests/unit/guard.test.ts']);
    expect(r.selected).toBe(0);
    expect(shardCount(r.selected)).toBe(1);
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

describe('the roll-up Unit Tests (affected)', () => {
  const gate = ci.jobs['unit-gate'].steps[0];
  const dir = mkdtempSync(path.join(tmpdir(), 'unit-gate-'));
  const gh = path.join(dir, 'gh');
  // a fake `gh api ...` that prints one page with the number of passed shards of the expected count
  const run = (env: Record<string, string>, passedShards: number) => {
    writeFileSync(gh, `#!/bin/sh\necho ${passedShards}\n`);
    chmodSync(gh, 0o755);
    const r = spawnSync('bash', ['-e', '-c', gate.run], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, REPO: 'o/r', RUN_ID: '1', GH_TOKEN: 'x', ...env },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const base = { CHANGES: 'success', UNIT: 'success', CODE: 'true', EXPECTED_SHARDS: '3' };

  it('passes when every expected shard passed', () => {
    expect(run(base, 3).code).toBe(0);
    expect(run({ ...base, EXPECTED_SHARDS: '1' }, 1).code).toBe(0);
    expect(run({ ...base, EXPECTED_SHARDS: '2' }, 2).code).toBe(0);
  });

  it.each(['failure', 'cancelled'])('fails when the unit job is %s (any shard failed)', unit => {
    expect(run({ ...base, UNIT: unit }, 3).code).toBe(1);
  });

  it('fails when a shard is missing even though the job result reads success', () => {
    const r = run(base, 2);
    expect(r.code).toBe(1);
    expect(r.out).toContain('expected 3 passed unit shards, found 2');
    expect(run({ ...base, EXPECTED_SHARDS: '2' }, 1).code).toBe(1);
    expect(run(base, 0).code).toBe(1);
  });

  it('a skipped unit job is a pass only when no code changed', () => {
    expect(run({ ...base, UNIT: 'skipped', CODE: 'false' }, 0).code).toBe(0);
    expect(run({ ...base, UNIT: 'skipped', CODE: 'true' }, 0).code).toBe(1);
    expect(run({ ...base, UNIT: 'skipped', CODE: '' }, 0).code).toBe(0);
  });

  it('fails when the affected paths could not be computed', () => {
    expect(run({ ...base, CHANGES: 'failure' }, 3).code).toBe(1);
  });

  it('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});

describe('the thresholds match the measured runs', () => {
  it('a selection just over MAX_TESTS gets 2 shards, a large one 3; related selections seen so far (up to about 360) stay on one runner', () => {
    expect(shardCount(MAX_TESTS + 1)).toBe(2);
    expect(shardCount(354)).toBe(1); // measured: 322 s on one runner
    expect(shardCount(138)).toBe(1); // measured: 526 s
    expect(shardCount(638)).toBe(3); // measured: 1801 s on one runner, over the 3-shard 12 to 17 minutes
  });
});

describe('a full run of unknown size is the whole suite', () => {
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
    expect(shardsFor({ mode: 'related', files: [], selected: 450 })).toBe(2);
    expect(shardsFor({ mode: 'full', files: [], selected: 450 })).toBe(2);
  });
});
