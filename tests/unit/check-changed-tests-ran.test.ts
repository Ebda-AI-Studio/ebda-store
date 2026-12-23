import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script, no types
import {
  changedUnitTests,
  problems,
  readReports,
  SKIPPED_BY_DESIGN,
  tally,
  warnings,
} from '../../scripts/ci/check-changed-tests-ran.mjs';
// @ts-expect-error plain .mjs script, no types
import { loadScope } from '../../scripts/ci/unit-scope.mjs';

const REPO = path.resolve(__dirname, '../..');
const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8');

const report = (name: string, statuses: string[], status = 'passed') => ({
  testResults: [
    {
      name: `/runner/work/ebda-store/ebda-store/${name}`,
      status,
      assertionResults: statuses.map(s => ({ status: s })),
    },
  ],
});

describe('check-changed-tests-ran (OPTIMIZE-1221 #3)', () => {
  const scope = loadScope();

  it('only test files inside the unit scope are checked (not sources, not integration or Playwright)', () => {
    const got = changedUnitTests(
      [
        'tests/unit/a.test.ts',
        'apps/web/src/x/y.test.tsx',
        'apps/api/src/z.ts',
        'README.md',
        'tests/integration/db.test.ts',
        'tests/builder-e2e/e.spec.ts',
      ],
      scope
    );
    expect(got).toEqual(['tests/unit/a.test.ts', 'apps/web/src/x/y.test.tsx']);
  });

  it('passes when every changed test ran and passed', () => {
    const rows = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('tests/unit/a.test.ts', ['passed', 'passed', 'skipped']) }]
    );
    expect(problems(rows)).toEqual([]);
  });

  it('FAILS when a changed test is missing from every shard report', () => {
    const rows = tally(
      ['tests/unit/a.test.ts', 'tests/unit/b.test.ts'],
      [{ json: report('tests/unit/a.test.ts', ['passed']) }]
    );
    expect(problems(rows)).toEqual([
      expect.stringContaining('tests/unit/b.test.ts: changed in this PR but missing'),
    ]);
  });

  it('FAILS when a changed test collected 0 tests (an empty file)', () => {
    const empty = tally(['tests/unit/a.test.ts'], [{ json: report('tests/unit/a.test.ts', []) }]);
    expect(problems(empty)[0]).toContain('collected 0 tests');
    expect(warnings(empty)).toEqual([]);
  });

  it('FAILS when every test of a changed file was skipped: nothing was proven', () => {
    const skipped = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('tests/unit/a.test.ts', ['skipped', 'todo']) }]
    );
    expect(problems(skipped)).toEqual([expect.stringContaining('all 2 tests were skipped')]);
    expect(warnings(skipped)).toEqual([]);
  });

  it('a file that is skipped by design is a WARNING, and each entry is a real test file with a reason', () => {
    const files = Object.keys(SKIPPED_BY_DESIGN);
    expect(changedUnitTests(files, scope)).toEqual(files);
    for (const f of files) {
      expect(readFileSync(path.join(REPO, f), 'utf8'), f).toMatch(/skip/);
      expect(SKIPPED_BY_DESIGN[f].length, f).toBeGreaterThan(10);
      const rows = tally([f], [{ json: report(f, ['skipped']) }]);
      expect(problems(rows), f).toEqual([]);
      expect(warnings(rows), f).toHaveLength(1);
      // it is not a free pass: a failure in it still fails
      expect(problems(tally([f], [{ json: report(f, ['failed']) }])), f).toHaveLength(1);
    }
  });

  it('one executed test is enough, and skipped tests never hide a failure', () => {
    // a file with one executed test is neither
    const ran = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('tests/unit/a.test.ts', ['passed', 'skipped']) }]
    );
    expect(warnings(ran)).toEqual([]);
    // skipped tests do not hide a failure in the same file
    const mixed = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('tests/unit/a.test.ts', ['skipped', 'failed']) }]
    );
    expect(problems(mixed)[0]).toContain('1 failed');
    expect(warnings(mixed)).toEqual([]);
  });

  it('FAILS on any failed test, and on a file that failed to load (no assertions, status failed)', () => {
    const failed = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('tests/unit/a.test.ts', ['passed', 'failed']) }]
    );
    const loadFail = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('tests/unit/a.test.ts', [], 'failed') }]
    );
    expect(problems(failed)[0]).toContain('1 failed');
    expect(problems(loadFail)[0]).toContain('failed');
  });

  it('matches by the end of the path, so another file with the same tail never counts for it', () => {
    const rows = tally(
      ['tests/unit/a.test.ts'],
      [{ json: report('other/tests/unit/xa.test.ts', ['passed']) }]
    );
    expect(rows[0].found).toBe(false);
  });

  it('an unreadable report is a failure, never skipped; a missing directory reads as no reports', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cctr-'));
    try {
      mkdirSync(path.join(dir, 'sub'));
      writeFileSync(
        path.join(dir, 'sub', 'ok.json'),
        JSON.stringify(report('tests/unit/a.test.ts', ['passed']))
      );
      writeFileSync(path.join(dir, 'bad.json'), '{ not json');
      const r = readReports(dir);
      expect(r.reports).toHaveLength(1);
      expect(r.unreadable).toHaveLength(1);
      expect(problems([], r.unreadable)[0]).toContain('unreadable report');
      expect(readReports(path.join(dir, 'nope')).reports).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('wiring in ci.yml', () => {
    const job = (id: string) => {
      const start = ci.search(new RegExp(`^  ${id}:\\s*$`, 'm'));
      expect(start).toBeGreaterThan(0);
      const rest = ci.slice(start + 1);
      const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
      return next < 0 ? rest : rest.slice(0, next);
    };

    it('both unit lanes (PR shards and merge-queue shards) write a vitest JSON report and upload it', () => {
      for (const id of ['unit', 'test-unit-shard']) {
        const j = job(id);
        expect(j, id).toMatch(/--reporter=json --outputFile\.json=\.vitest-json\//);
        expect(j, id).toMatch(/name: unit-json-/);
      }
    });

    it('the checker job runs on pull requests and merge groups and downloads every unit-json report', () => {
      const j = job('changed-tests-ran');
      expect(j).toMatch(
        /github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'/
      );
      expect(j).toMatch(/pattern: unit-json-\*/);
      expect(j).toMatch(/node scripts\/ci\/check-changed-tests-ran\.mjs --base /);
    });

    it('the Merge queue gate depends on it, so a changed test that never ran blocks the queue', () => {
      const gate = job('merge-queue-gate');
      const needs = gate.match(/needs:\s*\[([\s\S]*?)\]/)![1];
      expect(needs.split(',').map(s => s.trim())).toContain('changed-tests-ran');
    });
  });
});
