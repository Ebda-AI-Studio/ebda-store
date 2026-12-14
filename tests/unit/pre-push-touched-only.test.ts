/**
 * Ruling PREPUSH-TOUCHED-ONLY-1 (Ahmad, "Touched tests only"): the local pre-push gate runs lint + typecheck of the touched workspaces and ONLY the
 * tests of the changed files; the full suite and the repo-scanning tests run in GitHub CI. This runs the REAL scripts/ci/pre-push-extra.sh in a temp
 * tree with stub planner / npx / npm, and proves: one changed file -> `vitest related` for that file only, no scanner run; a failing related
 * test (or lint, or tsc) blocks the push (non-zero); a docs-only push runs nothing; the old scanner step needs PREPUSH_SCANNERS=1.
 * It also pins that CI still runs the whole unit tier, so nothing loses coverage.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';

const ROOT = join(__dirname, '../..');
let dir: string;

const sh = (p: string, body: string) => {
  writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(p, 0o755);
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'prepush-touched-'));
  mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
  mkdirSync(join(dir, 'packages/database/dist'), { recursive: true });
  mkdirSync(join(dir, 'packages/shared/dist'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  copyFileSync(
    join(ROOT, 'scripts/ci/pre-push-extra.sh'),
    join(dir, 'scripts/ci/pre-push-extra.sh')
  );
  sh(join(dir, 'scripts/ci/pre-push-slop.sh'), 'exit 0');
  sh(join(dir, 'scripts/ci/prepush-scanner-cache.sh'), 'exit 1');
  sh(join(dir, 'scripts/ci/prepush-slot.sh'), 'exec "$@"');
  // the planner stub prints the plan the test hands it
  writeFileSync(join(dir, 'scripts/ci/pre-push-plan.mjs'), 'console.log(process.env.PLAN_JSON);\n');
  // npx / npm stubs: log the call, fail when the call contains FAIL_ON
  const stub =
    'echo "$(basename "$0") $*" >> "$CALLS"\ncase "$*" in *"${FAIL_ON:-@@none@@}"*) exit 1;; esac\nexit 0';
  sh(join(dir, 'bin/npx'), stub);
  sh(join(dir, 'bin/npm'), stub);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PLAN = (over: object) =>
  JSON.stringify({
    mode: 'affected',
    lint: ['-w apps/web'],
    typecheck: ['apps/web/tsconfig.json'],
    related: ['apps/web/src/lib/format.ts'],
    exclude: ['**/tests/integration/**'],
    files: ['apps/web/src/lib/format.ts'],
    scanners: ['tests/unit/a-scanner.test.ts', 'tests/unit/b-scanner.test.ts'],
    ...over,
  });

function run(plan: object, env: Record<string, string> = {}) {
  const calls = join(dir, `calls-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(calls, '');
  const r = spawnSync('bash', ['scripts/ci/pre-push-extra.sh'], {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      BASE: 'abc',
      PLAN_JSON: PLAN(plan),
      CALLS: calls,
      ...env,
    },
    encoding: 'utf8',
  });
  return {
    code: r.status,
    out: `${r.stdout}${r.stderr}`,
    calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
  };
}

describe('pre-push runs the touched tests only', () => {
  it('one changed file: lint + typecheck of its workspace and vitest related for THAT file, no scanner, no full suite', () => {
    const r = run({});
    expect(r.code).toBe(0);
    expect(r.calls).toContain('npm run lint --if-present -w apps/web');
    expect(r.calls).toContain('npx tsc --noEmit -p apps/web/tsconfig.json');
    const vitest = r.calls.filter(c => c.startsWith('npx vitest'));
    expect(vitest).toHaveLength(1);
    expect(vitest[0]).toContain('vitest related --run');
    expect(vitest[0]).toContain('apps/web/src/lib/format.ts');
    expect(r.calls.join('\n')).not.toMatch(/a-scanner|b-scanner|vitest run\b/);
  });

  it('a failing related test blocks the push', () => {
    const r = run({}, { FAIL_ON: 'vitest related' });
    expect(r.code).not.toBe(0);
  });

  it('a failing lint or typecheck blocks the push too', () => {
    expect(run({}, { FAIL_ON: 'run lint' }).code).not.toBe(0);
    expect(run({}, { FAIL_ON: 'tsc --noEmit' }).code).not.toBe(0);
  });

  it('a docs-only push runs nothing', () => {
    const r = run({ mode: 'docs', lint: [], typecheck: [], related: [], files: ['docs/x.md'] });
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([]);
  });

  it('a change the planner cannot narrow checks the whole repo statically but runs NO test', () => {
    const r = run({ mode: 'full', related: [] });
    expect(r.code).toBe(0);
    expect(r.calls).toEqual(['npm run lint', 'npm run typecheck']);
  });

  it('too many changed files: related is left to CI (still lint and typecheck)', () => {
    const many = Array.from({ length: 9 }, (_, i) => `apps/web/src/f${i}.ts`);
    const r = run({ related: many }, { PREPUSH_RELATED_MAX: '6' });
    expect(r.code).toBe(0);
    expect(r.calls.some(c => c.startsWith('npx vitest'))).toBe(false);
    expect(r.calls).toContain('npx tsc --noEmit -p apps/web/tsconfig.json');
  });

  it('the old always-run scanners come back only with PREPUSH_SCANNERS=1', () => {
    const on = run({}, { PREPUSH_SCANNERS: '1' });
    expect(on.calls.join('\n')).toContain('a-scanner.test.ts');
    expect(run({}).calls.join('\n')).not.toContain('a-scanner');
  });

  it('PREPUSH_SKIP_STATIC=1 skips lint and typecheck but still runs the touched tests', () => {
    const r = run({}, { PREPUSH_SKIP_STATIC: '1' });
    expect(r.calls.some(c => c.startsWith('npm run lint') || c.includes('tsc'))).toBe(false);
    expect(r.calls.some(c => c.includes('vitest related'))).toBe(true);
  });
});

describe('nothing loses coverage: CI still runs the whole suite before merge', () => {
  const ci = yaml.load(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as any;
  const stepsText = (job: any) =>
    JSON.stringify((job.steps ?? []).map((s: any) => `${s.name ?? ''} ${s.run ?? ''}`));
  it('the unit tier runs in CI (shards, or the affected set on a PR with the full tier on the merge group)', () => {
    const unit = Object.entries(ci.jobs).filter(([k, j]: any) =>
      /unit/i.test(`${k} ${j.name ?? ''}`)
    );
    expect(unit.length).toBeGreaterThan(0);
    expect(unit.map(([, j]) => stepsText(j)).join(' ')).toMatch(
      /test:unit|vitest|unit-shard|pr-unit-select/
    );
  });
  it('lint, typecheck, integration and e2e jobs exist in CI', () => {
    const names = Object.entries(ci.jobs)
      .map(([k, j]: any) => `${k} ${j.name ?? ''}`.toLowerCase())
      .join('|');
    for (const part of ['lint', 'typecheck', 'integration', 'e2e']) expect(names).toContain(part);
  });
  it('the ruling is recorded', () => {
    expect(existsSync(join(ROOT, 'docs/rulings/PREPUSH-TOUCHED-ONLY-1.md'))).toBe(true);
  });
});
