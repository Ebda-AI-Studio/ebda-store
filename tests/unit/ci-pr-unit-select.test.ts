/**
 * CI-LEAN-1: the PR unit run is RELATED tests only. scripts/ci/pr-unit-select.mjs fails closed to the full affected-paths run, the
 * workflow wires its outputs into the unit job, and the red-main refusal sits in the merge-gate wrapper.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import yaml from 'js-yaml';
// @ts-expect-error - plain .mjs script, no type declarations
import * as prUnitSelect from '../../scripts/ci/pr-unit-select.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import { loadScope, inUnitScope, unitRoots, configExcludes } from '../../scripts/ci/unit-scope.mjs';

const { precheck, needles, select, repoWideTests, MAX_TESTS } = prUnitSelect;
const ROOT = path.resolve(__dirname, '../..');
const ci = yaml.load(readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as any;
const none = () => [] as string[];

describe('pr-unit-select: fails closed to the full run', () => {
  it.each([
    ['a root file', ['package.json']],
    ['a root dotfile', ['.gitignore', 'apps/web/a.ts']],
    ['the lockfile', ['package-lock.json']],
    ['a workspace package.json', ['apps/accounts/package.json']],
    ['a tsconfig anywhere', ['packages/shared/tsconfig.build.json']],
    ['a vitest config', ['vitest.shared.ts']],
    ['a *.config.* file', ['apps/web/next.config.mjs']],
    ['the prisma schema', ['packages/database/prisma/schema.prisma']],
    ['a migration', ['packages/database/prisma/migrations/2026_x/migration.sql']],
    ['an empty diff', ['']],
  ])('%s -> full', (_n, files) => {
    expect(select(files, none).mode).toBe('full');
  });
  it('more than MAX_TESTS referencing tests -> full', () => {
    const many = () => Array.from({ length: MAX_TESTS + 1 }, (_, i) => `tests/unit/t${i}.test.ts`);
    expect(select(['apps/api/src/x.ts'], many).mode).toBe('full');
  });
  it('a docs-only diff selects nothing and never reaches git', () => {
    const r = select(['docs/a.md', 'README.md'], () => {
      throw new Error('must not grep');
    });
    expect(r).toMatchObject({ mode: 'related', files: [] });
  });
});

describe('pr-unit-select: shard thresholds, with the real repo-wide list added to the referencing tests', () => {
  // `selected` is the referencing tests PLUS the repo-wide guards (tests/repo-wide-guards.txt): the 2-shard point is reached by a related run
  // of SHARD_TWO_AT - wide.length referencing tests, and every scanner added to that list moves it down by one.
  const wide = () => prUnitSelect.listedRepoWideGuards(undefined, false);
  const shardsOf = (refs: number) => {
    const grep = () => Array.from({ length: refs }, (_, i) => `tests/unit/ref-${i}.test.ts`);
    const r = select(['apps/api/src/x.ts'], grep, loadScope(), () => wide());
    return { r, shards: prUnitSelect.shardsFor(r) };
  };
  it('a related run takes 2 shards from (SHARD_TWO_AT - repo-wide list) referencing tests, which is below MAX_TESTS today', () => {
    const w = wide().length;
    const edge = prUnitSelect.SHARD_TWO_AT - w; // first referencing count that reaches 600
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(MAX_TESTS); // so the 2-shard path is live, not for growth
    const below = shardsOf(edge - 1);
    expect(below.r.mode).toBe('related');
    expect(below.shards).toBe(1);
    const at = shardsOf(edge);
    expect(at.r.mode).toBe('related');
    expect(at.shards).toBe(2);
    expect(at.r.selected).toBe(prUnitSelect.SHARD_TWO_AT);
    // more than MAX_TESTS referencing tests is the full run: always 3
    const full = shardsOf(MAX_TESTS + 1);
    expect(full.r.mode).toBe('full');
    expect(full.shards).toBe(3);
  });
});

describe('pr-unit-select: related selection', () => {
  it('runs the changed sources plus every test that references them', () => {
    const grep = (n: string[]) =>
      n.includes('apps/api/src/routes/order.routes') ? ['tests/unit/pin.test.ts'] : [];
    const r = select(['apps/api/src/routes/order.routes.ts'], grep);
    expect(r.mode).toBe('related');
    // + the tree-walking Node-build import guard, forced for every apps/api/src change (ALWAYS_WITH)
    expect(r.files).toEqual([
      'apps/api/src/routes/order.routes.ts',
      'tests/unit/pin.test.ts',
      'tests/unit/api-node-build-imports.test.ts',
    ]);
  });
  it('CI-SPEED-1: a new money-looking source file runs the provenance walker (it ejected two queue runs on unit shard 2/3)', () => {
    const r = select(['apps/api/src/services/payouts/new-money.service.ts'], none);
    expect(r.files).toContain('tests/unit/review-provenance-ci.test.ts');
    expect(select(['apps/web/src/app/page.tsx'], none).files).not.toContain(
      'tests/unit/review-provenance-ci.test.ts'
    );
  });
  it('needles: full path, extensionless path and the parent dir of a deep file', () => {
    expect(needles(['apps/api/src/routes/order.routes.ts'])).toEqual([
      'apps/api/src/routes/order.routes.ts',
      'apps/api/src/routes/order.routes',
      'apps/api/src/routes',
    ]);
    expect(needles(['scripts/a.mjs'])).not.toContain('scripts');
  });
  it('.github and scripts changes stay on the related path (pins reference them by path)', () => {
    expect(precheck(['.github/workflows/ci.yml', 'scripts/ci/x.mjs']).mode).toBe('related');
  });
  it('the CLI fails closed to full when the diff cannot be read', () => {
    const r = spawnSync(
      'node',
      ['scripts/ci/pr-unit-select.mjs', '--base', 'definitely-not-a-ref'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: '' },
      }
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('unit_mode=full');
  });
});

describe('pr-unit-select: scope = what the full unit job runs (derived, not copied)', () => {
  const scope = loadScope();
  it('roots come from the full lane, excludes from vitest.config.ts', () => {
    expect(scope.roots).toEqual(
      unitRoots(readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'))
    );
    expect(scope.roots).toContain('tests/unit');
    expect(scope.roots).not.toContain('tests/integration');
    expect(scope.excludes).toEqual(
      configExcludes(readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8'))
    );
    expect(scope.excludes).toContain('apps/api/workers-test/**');
  });
  it('unitRoots reads exactly the real full-lane roots (no flags, no templated junk)', () => {
    const roots = unitRoots(readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
    expect(roots).toEqual([
      'tests/unit',
      'packages/shared/src',
      'packages/database/src',
      'packages/ui/src',
      'packages/cf-schema',
      'packages/cf-migrate',
      'packages/repo',
      'apps/web',
      'apps/admin/src',
      'apps/orders',
    ]);
    expect(roots.join(' ')).not.toMatch(/[{}$]|matrix|--/);
  });
  it('unitRoots throws when the parse finds nothing, and the selector then falls back to full', () => {
    expect(() => unitRoots('jobs:\n  test-unit-shard:\n    steps: []\n')).toThrow();
    expect(() => unitRoots('jobs:\n  other:\n')).toThrow();
    // a repo whose ci.yml yields no roots: loadScope throws, and main() turns any throw into mode=full
    const dir = mkdtempSync(path.join(tmpdir(), 'unit-scope-'));
    try {
      mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
      writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'jobs:\n  other:\n');
      writeFileSync(path.join(dir, 'vitest.config.ts'), 'export default {};\n');
      expect(() => loadScope(dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('a changed source whose only related tests are integration tests yields no integration test', () => {
    const grep = () => [
      'tests/integration/warehouse/reconcile-endpoint.test.ts',
      'apps/api/src/__tests__/x.test.ts',
    ];
    const r = select(['apps/api/src/lib/warehouse.ts'], grep);
    expect(r.mode).toBe('related');
    expect(r.files.filter((f: string) => f.includes('integration'))).toEqual([]);
    expect(r.files).toEqual([
      'apps/api/src/lib/warehouse.ts',
      'tests/unit/api-node-build-imports.test.ts',
      'tests/unit/review-provenance-ci.test.ts',
    ]);
  });
  it('a changed integration test file is not listed for the unit job either; unit ones are', () => {
    const r = select(['tests/integration/a.test.ts', 'tests/unit/b.test.ts'], none);
    expect(r.files).toEqual(['tests/unit/b.test.ts']);
  });
  it('inUnitScope honours roots and the config excludes', () => {
    expect(inUnitScope('tests/unit/a.test.ts', scope)).toBe(true);
    expect(inUnitScope('tests/integration/a.test.ts', scope)).toBe(false);
    expect(inUnitScope('apps/web/src/a.test.tsx', scope)).toBe(true);
    expect(inUnitScope('apps/accounts/src/a.test.ts', scope)).toBe(false);
    expect(inUnitScope('packages/repo/workers-test/a.test.ts', scope)).toBe(false);
  });
});

describe('pr-unit-select: code + docs, renames, safe list passing', () => {
  it('docs paths feed the reference search when the diff also has code', () => {
    let seen: string[] = [];
    const grep = (n: string[]) => {
      seen = n;
      return n.includes('docs/README.md') ? ['tests/unit/rulings-index.test.ts'] : [];
    };
    const r = select(['apps/api/src/x.ts', 'docs/README.md'], grep);
    expect(seen).toContain('docs/README.md');
    expect(r.files).toContain('tests/unit/rulings-index.test.ts');
    expect(r.files).not.toContain('docs/README.md');
  });
  it('the CLI diff uses --no-renames so a rename lists the old AND new path', () => {
    expect(readFileSync(path.join(ROOT, 'scripts/ci/pr-unit-select.mjs'), 'utf8')).toContain(
      "'--no-renames'"
    );
  });
  it('the CLI emits the list newline-separated in GITHUB_OUTPUT heredoc form', () => {
    const r = spawnSync('node', ['scripts/ci/pr-unit-select.mjs', '--base', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: '' },
    });
    expect(r.stdout).toContain('unit_related<<UNIT_RELATED_EOF');
  });
});

describe('pr-unit-select: guards that read the whole repo run on every PR (row 800)', () => {
  const guard = 'tests/unit/no-force-branding.test.ts';
  it('a code change runs every repo-wide guard, although nothing imports or names them', () => {
    const r = select(['apps/admin/src/x.tsx'], none, loadScope(), repoWideTests);
    expect(repoWideTests(['apps/admin/src/x.tsx']).length).toBeGreaterThan(30);
    expect(r.files).toContain('tests/unit/store-canon-guards.test.ts');
    expect(r.files).toEqual(expect.arrayContaining(repoWideTests(['apps/admin/src/x.tsx'])));
    expect(r.files).toContain(guard);
  });
  it('a docs-only change lists the guards that can notice docs and is marked docs-only', () => {
    const r = select(['docs/a.md'], none, loadScope(), repoWideTests);
    expect(r).toMatchObject({ mode: 'related', docsOnly: true });
    expect(r.files.length).toBeGreaterThan(10);
  });
  it('the CLI hands the real repo-wide list to the selection', () => {
    expect(readFileSync(path.join(ROOT, 'scripts/ci/pr-unit-select.mjs'), 'utf8')).toContain(
      'select(files, gitGrepTests, loadScope(), repoWideTests)'
    );
  });
  it('Repo guards runs the docs-only list on a pull request and cannot pass over a failure', () => {
    const step = ci.jobs.guards.steps.find((s: any) => String(s.run).includes('--docs-list'));
    expect(step.if).toBe("github.event_name == 'pull_request'");
    expect(step.run).toContain('npx vitest run "${tests[@]}"');
    expect(step['continue-on-error']).toBeUndefined();
    expect(step.run).not.toContain('|| true');
  });
});

describe('workflow wiring', () => {
  it('changes runs the selector and exposes its outputs; the unit job reads them', () => {
    expect(ci.jobs.changes.steps.some((s: any) => s.id === 'unit-select')).toBe(true);
    expect(ci.jobs.changes.outputs.unit_mode).toContain('steps.unit-select.outputs.unit_mode');
    expect(ci.jobs.changes.outputs.unit_related).toContain(
      'steps.unit-select.outputs.unit_related'
    );
    const step = ci.jobs.unit.steps.find((s: any) =>
      String(s.run).includes('vitest run $UNIT_PATHS')
    );
    expect(step.run).toContain('vitest related --run "${related[@]}"');
    expect(step.run).toContain('--config scripts/ci/vitest.pr-related.config.ts');
    // never an unquoted word-split of the list
    expect(step.run).not.toMatch(/vitest related --run \$UNIT_RELATED/);
    expect(step.env.UNIT_MODE).toContain('needs.changes.outputs.unit_mode');
    // the whole-suite count (3) applies only outside related mode; related mode takes the selector's own count (tests/unit/ci-unit-shards.test.ts)
    for (const v of [ci.jobs.unit.strategy.matrix.shard, ci.jobs.unit.name, step.env.UNIT_SHARDS])
      expect(String(v)).toContain("needs.changes.outputs.unit_mode != 'related'");
  });
  it('the full lane (merge_group / main / nightly) never uses the selector', () => {
    for (const j of ['test-unit-shard', 'test-unit'])
      expect(JSON.stringify(ci.jobs[j])).not.toMatch(/unit-select|unit_related|vitest related/);
  });
});

describe('red main blocks merges except its fix (merge-gate wrapper)', () => {
  const run = (probe: string) =>
    spawnSync(
      'bash',
      [
        'scripts/ci/merge-gate.sh',
        '7',
        'abcdef1234567890',
        '--dry-run',
        '--repo',
        'o/r',
        '--polls',
        '1',
        '--interval',
        '0',
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          MERGE_GATE_RED_MAIN_CMD: probe,
          MERGE_GATE_VIEW_CMD: 'echo {}',
          MERGE_GATE_MAX_TICKS: '1',
          MERGE_GATE_MAX_WAIT_S: '1',
          MERGE_GATE_REQUIRED_JSON: '["x"]',
        },
      }
    );
  it('an open ci-main-red issue refuses an ordinary PR (exit 3)', () => {
    const r = run('echo 1 false');
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('main is RED');
  });
  it('a PR labelled fixes-main-red is not refused by the red-main rule', () => {
    expect(run('echo 1 true').stderr).not.toContain('main is RED');
  });
  it('a green main is not refused by the red-main rule', () => {
    expect(run('echo 0 false').stderr).not.toContain('main is RED');
  });
  it('an unreadable state refuses (exit 2), never fails open', () => {
    expect(run('echo boom').status).toBe(2);
  });
});

describe('red-main check opt-out is explicit (merge-gate wrapper)', () => {
  const gate = (env: Record<string, string>, extra: string[] = []) =>
    spawnSync(
      'bash',
      [
        'scripts/ci/merge-gate.sh',
        '7',
        'abcdef1234567890',
        '--dry-run',
        '--repo',
        'o/r',
        '--polls',
        '1',
        '--interval',
        '0',
        ...extra,
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          MERGE_GATE_VIEW_CMD: 'echo {}',
          MERGE_GATE_MAX_TICKS: '1',
          MERGE_GATE_MAX_WAIT_S: '1',
          MERGE_GATE_REQUIRED_JSON: '["x"]',
          MERGE_GATE_SKIP_RED_MAIN: '',
          MERGE_GATE_RED_MAIN_CMD: '',
          ...env,
        },
      }
    );
  it('SKIP_RED_MAIN=0 does NOT skip the check (only the exact value 1 does)', () => {
    const r = gate({ MERGE_GATE_SKIP_RED_MAIN: '0', MERGE_GATE_RED_MAIN_CMD: 'echo 1 false' });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('main is RED');
  });
  it('SKIP_RED_MAIN=1 skips with a loud line', () => {
    const r = gate({ MERGE_GATE_SKIP_RED_MAIN: '1', MERGE_GATE_RED_MAIN_CMD: 'echo 1 false' });
    expect(r.stderr).toContain('red-main check SKIPPED');
    expect(r.stderr).not.toContain('main is RED');
  });
  it('MERGE_GATE_VIEW_CMD alone no longer skips the check', () => {
    const r = gate({ MERGE_GATE_RED_MAIN_CMD: 'echo boom' });
    expect(r.status).toBe(2);
    const r2 = gate({ MERGE_GATE_RED_MAIN_CMD: 'echo 1 false' }); // seam set, probe says red
    expect(r2.status).toBe(3);
  });
  it('--repo=X is rejected loudly (exit 64), never silently mis-parsed', () => {
    const r = spawnSync(
      'bash',
      ['scripts/ci/merge-gate.sh', '7', 'abcdef1234567890', '--repo=o/r'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 20000,
        env: { ...process.env, MERGE_GATE_SKIP_RED_MAIN: '1' },
      }
    );
    expect(r.status).toBe(64);
    expect(r.stderr).toContain('not supported');
  });
});
