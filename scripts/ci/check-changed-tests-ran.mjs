#!/usr/bin/env node
/**
 * OPTIMIZE-1221 #3: prove that every test file a pull request ADDED or CHANGED actually ran.
 *
 * A test that is never collected (a glob that misses its directory, a selector that skips it, a shard that dropped it) is a green check that
 * proves nothing. The unit shards write a vitest JSON report each (`--reporter=json --outputFile.json=...`); this reads them all and fails when
 * a changed test file that the unit job is meant to run:
 *   - is missing from every shard report,
 *   - collected 0 tests (an empty file),
 *   - had every test skipped (nothing executed), unless SKIPPED_BY_DESIGN names it: then it is a warning, or
 *   - has any failed test.
 * Only files inside the unit scope count (scripts/ci/unit-scope.mjs: the roots of the full unit job minus the vitest excludes); Playwright, workerd
 * and integration tests are proven by their own jobs. Deleted files are not checked.
 *
 * CLI: node scripts/ci/check-changed-tests-ran.mjs --base <ref> --reports <dir> [--tree-proven]
 *   --base         the base ref/sha; the diff is merge-base(base, HEAD)..HEAD (added / copied / modified / renamed files).
 *   --reports      a directory searched (recursively) for vitest JSON reports (*.json).
 *   --tree-proven  the merge queue skipped the test jobs because this exact tree was already proven: nothing to check, says so and exits 0.
 * Node builtins only (the job runs before any npm ci).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inUnitScope, loadScope } from './unit-scope.mjs';

/** The files that never execute a test in the unit job, and why. A new entry needs a reason a reviewer accepts. */
export const SKIPPED_BY_DESIGN = {
  'packages/repo/test/prisma-lite-reads.diff.test.ts': 'compares with a real Postgres; the unit job has none',
  'packages/repo/test/prisma-lite-writes.diff.test.ts': 'compares with a real Postgres; the unit job has none',
  'tests/unit/capability-baselines-write.test.ts': 'a generator, runs only with CAPABILITY_WRITE_BASELINES=1',
  'tests/unit/model3d-viewport-height.test.ts': 'needs Chromium; the unit job installs no browser',
};

const TEST_FILE =/\.(test|spec)\.(js|mjs|cjs|ts|mts|cts|jsx|tsx)$/;

/** Repo-relative test files (in the unit scope) in a list of changed paths. */
export function changedUnitTests(files, scope) {
  return files
    .map(f => f.replace(/^\.\//, ''))
    .filter(f => TEST_FILE.test(f) && inUnitScope(f, scope));
}

/** Every *.json under dir (recursive), parsed; a file that is not valid JSON is reported, never skipped silently. */
export function readReports(dir) {
  const out = [];
  const bad = [];
  const walk = d => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.json')) {
        try {
          out.push({ file: p, json: JSON.parse(readFileSync(p, 'utf8')) });
        } catch (e) {
          bad.push(`${p}: ${e.message}`);
        }
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { reports: out, unreadable: bad };
}

/**
 * Per changed test: how many tests ran and failed, over every report. A file can appear in more than one report (it never should: shards split
 * by file), so the counts add up.
 * @returns {{file:string, found:boolean, executed:number, failed:number}[]}
 */
export function tally(changed, reports) {
  const rows = new Map(
    changed.map(f => [f, { file: f, found: false, collected: 0, executed: 0, failed: 0 }])
  );
  for (const { json } of reports) {
    for (const tr of json.testResults ?? []) {
      const name = String(tr.name ?? '').replace(/\\/g, '/');
      for (const row of rows.values()) {
        if (name !== row.file && !name.endsWith('/' + row.file)) continue;
        row.found = true;
        const asserts = tr.assertionResults ?? [];
        row.collected += asserts.length;
        row.executed += asserts.filter(a => a.status === 'passed' || a.status === 'failed').length;
        row.failed += asserts.filter(a => a.status === 'failed').length;
        // a file that failed to load has no assertions but a failed status: that is a failure, not "0 tests"
        if (tr.status === 'failed' && asserts.length === 0) row.failed += 1;
      }
    }
  }
  return [...rows.values()];
}

/** @returns {string[]} one message per problem; empty = every changed test ran and passed */
export function problems(rows, unreadable = []) {
  const out = unreadable.map(u => `unreadable report ${u}`);
  for (const r of rows) {
    if (!r.found)
      out.push(
        `${r.file}: changed in this PR but missing from every unit shard report (it never ran)`
      );
    else if (r.failed > 0) out.push(`${r.file}: ${r.failed} failed`);
    else if (r.collected === 0) out.push(`${r.file}: collected 0 tests (an empty file)`);
    else if (r.executed === 0 && !Object.hasOwn(SKIPPED_BY_DESIGN, r.file))
      out.push(`${r.file}: all ${r.collected} tests were skipped, none executed (it proves nothing)`);
  }
  return out;
}

/** Not failures: a changed file that is skipped by design. Shown as an annotation. */
export function warnings(rows) {
  return rows
    .filter(
      r =>
        r.found &&
        r.failed === 0 &&
        r.collected > 0 &&
        r.executed === 0 &&
        Object.hasOwn(SKIPPED_BY_DESIGN, r.file)
    )
    .map(r => `${r.file}: not proven here, every test is skipped (${SKIPPED_BY_DESIGN[r.file]})`);
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
}

function main() {
  const base = arg('--base');
  const dir = arg('--reports');
  if (!base || !dir) {
    console.error(
      'usage: check-changed-tests-ran.mjs --base <ref> --reports <dir> [--tree-proven]'
    );
    process.exit(2);
  }
  const mb = execFileSync('git', ['merge-base', base, 'HEAD'], { encoding: 'utf8' }).trim();
  const diff = execFileSync('git', ['diff', '--name-only', '--diff-filter=ACMR', mb, 'HEAD'], {
    encoding: 'utf8',
  });
  const changed = changedUnitTests(diff.split('\n').filter(Boolean), loadScope());
  console.log(`changed unit tests vs ${mb.slice(0, 10)}: ${changed.length}`);
  if (changed.length === 0) return;
  if (process.argv.includes('--tree-proven')) {
    console.log(
      '::notice::this exact tree was proven by an earlier merge group; the test jobs were skipped, nothing to check'
    );
    return;
  }
  const { reports, unreadable } = readReports(dir);
  console.log(`unit reports read: ${reports.length}`);
  const rows = tally(changed, reports);
  for (const r of rows)
    console.log(`  ${r.file}: found=${r.found} executed=${r.executed} failed=${r.failed}`);
  for (const w of warnings(rows)) console.log(`::warning::${w}`);
  const bad = problems(rows, unreadable);
  if (bad.length) {
    for (const b of bad) console.log(`::error::${b}`);
    process.exit(1);
  }
  console.log('every changed unit test file ran and passed, except the ones warned about above');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
