/**
 * Decision 8 / canon D07-021 (expand-only migrations) is ENFORCED in CI, with a mutation proof.
 *
 * The guard is the vendored foundation script. This file proves (1) the real CLI, on a real git diff, fails a PR that adds a destructive migration
 * (the mutation: a bad migration file) and passes it with the `destructive-migration` label, (2) the workflow that runs it is wired as a REQUIRED
 * check that re-runs on a label change, and (3) every migrations directory in the repo is one the guard scans.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { requiredChecks } from '../../scripts/ci/merge-gate-required.mjs';

const ROOT = path.resolve(__dirname, '../..');
const GUARD = path.join(ROOT, 'scripts/foundation/migration-guard.mjs');
const WORKFLOW = path.join(ROOT, '.github/workflows/migration-guard.yml');

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' });

/** A scratch repo with one committed migration on `main` and a PR branch that adds `sql` as the next migration. */
function prRepo(sql: string): string {
  const cwd = mkdtempSync(path.join(tmpdir(), 'migration-guard-'));
  dirs.push(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.email', 't@example.com');
  git(cwd, 'config', 'user.name', 't');
  mkdirSync(path.join(cwd, 'packages/cf-schema/migrations/store'), { recursive: true });
  writeFileSync(
    path.join(cwd, 'packages/cf-schema/migrations/store/0001_init.sql'),
    'CREATE TABLE a (id TEXT);\n'
  );
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'base');
  git(cwd, 'checkout', '-q', '-b', 'pr');
  writeFileSync(path.join(cwd, 'packages/cf-schema/migrations/store/0002_next.sql'), sql);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'pr');
  return cwd;
}

const run = (cwd: string, labels?: string[]) =>
  spawnSync('node', [GUARD, '--base', 'main', '--dir', 'migrations', '--ext', 'sql'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, PR_LABELS: labels ? JSON.stringify(labels) : '' },
  });

describe('migration guard in CI (Decision 8, mutation proof)', () => {
  it.each([
    ['DROP TABLE', 'DROP TABLE a;\n'],
    ['DROP COLUMN', 'ALTER TABLE a DROP COLUMN id;\n'],
    ['RENAME COLUMN', 'ALTER TABLE a RENAME COLUMN id TO ident;\n'],
    ['RENAME TABLE', 'ALTER TABLE a RENAME TO b;\n'],
    ['NOT NULL without DEFAULT', 'ALTER TABLE a ADD COLUMN c TEXT NOT NULL;\n'],
    ['DELETE without WHERE', 'DELETE FROM a;\n'],
  ])('a PR adding %s fails, and passes only with the destructive-migration label', (_n, sql) => {
    const cwd = prRepo(sql);
    const bad = run(cwd);
    expect(bad.status, bad.stdout + bad.stderr).toBe(1);
    expect(bad.stderr).toContain('expand-only');
    expect(run(cwd, ['bug']).status).toBe(1); // an unrelated label does not unlock it
    expect(run(cwd, ['deploy-change']).status).toBe(1); // the Decision 7 label is a different gate
    const ok = run(cwd, ['destructive-migration']);
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
  });

  it('an expand-only migration passes with no label', () => {
    const cwd = prRepo(
      'CREATE TABLE b (id TEXT PRIMARY KEY, a_id TEXT);\nALTER TABLE a ADD COLUMN c TEXT;\n'
    );
    const r = run(cwd);
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });

  it('the committed fixtures behave as the workflow negative control expects', () => {
    const f = (n: string) => path.join(ROOT, 'tests/fixtures/migration-guard', n);
    expect(spawnSync('node', [GUARD, '--files', f('destructive.sql')]).status).toBe(1);
    expect(spawnSync('node', [GUARD, '--files', f('expand-only.sql')]).status).toBe(0);
  });
});

describe('migration guard workflow wiring', () => {
  const wf = readFileSync(WORKFLOW, 'utf8');
  it('runs the vendored script on every pull request, re-runs on a label change, and has no job-level if', () => {
    expect(wf).toMatch(/scripts\/foundation\/migration-guard\.mjs --base "\$BASE_SHA"/);
    expect(wf).toMatch(/types: \[opened, synchronize, reopened, labeled, unlabeled\]/);
    // CI-SPEED-1: a STEP-level scope may skip the work (the job still reports success); a JOB-level `if` would drop the required check
    expect(wf).not.toMatch(/^ {4}if:/m);
    expect(wf).toContain('id: scope');
    const guarded = wf.match(/^ {8}if: steps\.scope\.outputs\.run == 'true'$/gm) ?? [];
    expect(guarded.length).toBe(4); // checkout, setup-node, negative control, scan
    expect(wf).not.toMatch(/paths(-ignore)?:/);
    expect(wf).toMatch(
      /PR_LABELS: \$\{\{ toJSON\(github\.event\.pull_request\.labels\.\*\.name\) \}\}/
    );
  });
  describe('the scope step, run as written with a stand-in gh', () => {
    const BASE = 'b'.repeat(40);
    const HEAD = 'a'.repeat(40);
    /** `answer` = the compare answer; null = the API call fails. The stand-in applies the real --jq program with jq. */
    const scope = (answer: { files: object[] } | null) => {
      const step = (
        yaml.load(wf) as {
          jobs: Record<
            string,
            { steps: { id?: string; run: string; env: Record<string, string> }[] }
          >;
        }
      ).jobs['migration-guard'].steps.find(s => s.id === 'scope')!;
      expect(step.env.BASE_SHA).toBe('${{ github.event.pull_request.base.sha }}');
      expect(step.env.HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
      const dir = mkdtempSync(path.join(tmpdir(), 'mig-scope-'));
      dirs.push(dir);
      writeFileSync(path.join(dir, 'answer.json'), JSON.stringify(answer));
      writeFileSync(
        path.join(dir, 'gh'),
        // only the comparison of exactly this event's commits is answered: the PR's current file list would be another commit's
        `#!/bin/sh
[ "$2" = "repos/o/r/compare/${BASE}...${HEAD}" ] && [ "$3" = --jq ] || exit 1
${answer ? `exec jq -r "$4" "${dir}/answer.json"` : 'exit 1'}
`,
        { mode: 0o755 }
      );
      writeFileSync(path.join(dir, 'step.sh'), step.run);
      const out = path.join(dir, 'out');
      const r = spawnSync('bash', ['-e', path.join(dir, 'step.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_OUTPUT: out,
          REPO: 'o/r',
          BASE_SHA: BASE,
          HEAD_SHA: HEAD,
        },
      });
      expect(r.status, r.stderr).toBe(0);
      return readFileSync(out, 'utf8').trim();
    };
    const docs = (n: number) => Array.from({ length: n }, (_, i) => ({ filename: `docs/${i}.md` }));

    it('runs the guard for a migration in this commit, also one renamed away', () => {
      expect(scope({ files: [{ filename: 'apps/accounts/migrations/0010_x.sql' }] })).toBe(
        'run=true'
      );
      expect(
        scope({
          files: [
            {
              filename: 'old/x.sql',
              previous_filename: 'packages/cf-schema/migrations/a/0001.sql',
            },
          ],
        })
      ).toBe('run=true');
    });
    it('skips only on a complete list without one', () => {
      expect(scope({ files: docs(299) })).toBe('run=false');
    });
    it('runs the guard on any doubt: a list GitHub cut at 300, an empty list, a failed call', () => {
      expect(scope({ files: docs(300) })).toBe('run=true');
      expect(scope({ files: [] })).toBe('run=true');
      expect(scope(null)).toBe('run=true');
    });
  });
  it('is a REQUIRED check for the merge gate', () => {
    expect(requiredChecks(path.join(ROOT, '.github/workflows'))).toContain(
      'Expand-only migrations (Decision 8)'
    );
  });
  it('scans every migrations directory the repo has (a new dir with another name would escape it)', () => {
    const tracked = execFileSync('git', ['ls-files', '--', '*.sql'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    const migrationDirs = new Set(
      tracked
        .filter(f => f.split('/').includes('migrations'))
        .map(f => f.slice(0, f.lastIndexOf('/')))
    );
    expect(migrationDirs.size).toBeGreaterThan(3);
    // every SQL migration lives under a path segment named exactly `migrations`, or under the deliberately unscanned staging dir
    const strays = tracked.filter(
      f =>
        /migrat/i.test(f) &&
        !f.split('/').includes('migrations') &&
        !f.includes('/migrations-pending/') &&
        !f.startsWith('tests/fixtures/')
    );
    expect(strays).toEqual([]);
  });
});
