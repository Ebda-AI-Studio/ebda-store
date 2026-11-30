import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { changedFiles, check, LABEL } from '../../scripts/ci/deploy-change-label.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'dcl-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Isolated env: a hook may export GIT_DIR (test-isolation standard).
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (cwd: string, ...a: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a],
    {
      cwd,
      env,
      encoding: 'utf8',
    }
  ).trim();
const commit = (cwd: string, file: string, msg: string) => {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), msg + Math.random());
  git(cwd, 'add', file);
  git(cwd, 'commit', '-m', msg);
};

/** Reproduces CI: PR branched from `base`, main then gained `mainFile`, HEAD = merge of PR into the new main. */
function scenario(name: string, prFile: string, mainFile: string) {
  const cwd = path.join(dir, name);
  mkdirSync(cwd);
  git(cwd, 'init', '-b', 'main');
  commit(cwd, 'README.md', 'init');
  const staleBase = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-b', 'pr');
  commit(cwd, prFile, 'pr change');
  git(cwd, 'checkout', 'main');
  commit(cwd, mainFile, 'main gains deploy change');
  git(cwd, 'checkout', '--detach', 'main');
  git(cwd, 'merge', '--no-ff', 'pr', '-m', 'merge');
  return { cwd, staleBase };
}

const M = (file: string) => ({ file, status: 'M' });

describe('deploy-change-label (D07-008: money, auth, destructive migrations, infra deletes only)', () => {
  it('passes a PR with no protected files even when main gained a deploy change after the PR base', () => {
    const { cwd, staleBase } = scenario(
      'clean',
      'src/app.ts',
      '.github/workflows/cf-api-deploy.yml'
    );
    const files = changedFiles(cwd, staleBase);
    expect(files).toEqual([{ file: 'src/app.ts', status: 'A' }]);
    expect(check(files, []).ok).toBe(true);
  });

  it('a money path needs the label and passes with it', () => {
    const { cwd, staleBase } = scenario(
      'money',
      'apps/api/src/services/billing/period.ts',
      'docs/x.md'
    );
    const files = changedFiles(cwd, staleBase);
    expect(check(files, []).ok).toBe(false);
    expect(check(files, []).changed[0].kind).toBe('money');
    expect(check(files, [LABEL]).ok).toBe(true);
  });

  it('an auth path needs the label', () => {
    expect(check([M('apps/accounts/src/otp.ts')], []).ok).toBe(false);
    expect(check([M('apps/api/src/services/login-gate.ts')], [LABEL]).ok).toBe(true);
  });

  it('editing a deploy workflow, the deploy planner or cf-build.sh no longer needs the label', () => {
    for (const f of [
      '.github/workflows/cf-api-deploy.yml',
      'scripts/ci/deploy-plan.mjs',
      'scripts/ci/deploy-guard.mjs',
      'scripts/cf-build.sh',
      'scripts/ci/api-required-secrets.json',
    ])
      expect(check([M(f)], []).ok).toBe(true);
  });

  it('test files under a protected path never trigger it', () => {
    expect(
      check([M('apps/accounts/test/otp.test.ts'), M('apps/api/src/services/billing/x.test.ts')], [])
        .ok
    ).toBe(true);
  });

  it('a NEW migration with DROP COLUMN needs the label; an additive one does not', () => {
    const drop = [{ file: 'packages/cf-schema/migrations/store/0009_x.sql', status: 'A' }];
    expect(check(drop, [], () => 'ALTER TABLE t DROP COLUMN c;').ok).toBe(false);
    expect(check(drop, [LABEL], () => 'ALTER TABLE t DROP COLUMN c;').ok).toBe(true);
    expect(check(drop, [], () => 'ALTER TABLE t ADD COLUMN c TEXT;').ok).toBe(true);
  });

  it('deleting infra (a wrangler config, a deploy workflow) or removing a binding needs the label', () => {
    expect(check([{ file: 'apps/web/wrangler.jsonc', status: 'D' }], []).ok).toBe(false);
    expect(check([{ file: '.github/workflows/cf-api-deploy.yml', status: 'D' }], []).ok).toBe(
      false
    );
    expect(
      check(
        [M('apps/api/wrangler.jsonc')],
        [],
        () => '',
        () => '-  "binding": "DB",'
      ).ok
    ).toBe(false);
    expect(
      check(
        [M('apps/api/wrangler.jsonc')],
        [],
        () => '',
        () => '-  "ISSUER": "x",'
      ).ok
    ).toBe(true);
    expect(check([{ file: 'docs/old.md', status: 'D' }], []).ok).toBe(true);
  });

  it('falls back to base...HEAD on a non-merge HEAD', () => {
    const cwd = path.join(dir, 'linear');
    mkdirSync(cwd);
    git(cwd, 'init', '-b', 'main');
    commit(cwd, 'README.md', 'init');
    const base = git(cwd, 'rev-parse', 'HEAD');
    commit(cwd, 'scripts/cf-build.sh', 'deploy');
    expect(changedFiles(cwd, base)).toEqual([{ file: 'scripts/cf-build.sh', status: 'A' }]);
  });

  it('keeps the protected-path list in ONE json file', () => {
    expect(
      readFileSync(path.join(__dirname, '../../scripts/ci/deploy-change-paths.json'), 'utf8')
    ).toContain('"money"');
    expect(
      readFileSync(path.join(__dirname, '../../scripts/ci/deploy-change-label.mjs'), 'utf8')
    ).not.toMatch(/DEPLOY_FILE/);
  });
});
