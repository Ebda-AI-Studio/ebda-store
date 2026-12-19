/**
 * FLOW-OPT-1 / HEAVY-ON-CI-1216: the cheap local preflight, and the enforcers behind it.
 *  - scripts/ci/preflight.sh = related unit tests + the repo-wide guards (ALWAYS) + the PR body check + a reminder; never the heavy suites, never in the pre-push hook;
 *  - tests/repo-wide-guards.txt is the list of tree-walking guards every PR runs in CI too (#1488 was ejected from the merge queue by two of them that
 *    `vitest related` never selects);
 *  - the PR body check warns (never fails) when "## Preflight" is missing.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPrBody, preflightWarnings } from '../../.github/pr-quality/pr-body-check.mjs';
import { listedRepoWideGuards, repoWideTests, select } from '../../scripts/ci/pr-unit-select.mjs';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const BODY = `## Verified\nran the thing, 12 passed\n## Not verified\nthe real device\n## Cost-if-wrong\nOne screen shows the wrong label.\n`;

describe('the PR body check warns about a missing Preflight section and never fails on it', () => {
  it('missing, placeholder and real', () => {
    expect(preflightWarnings({ body: BODY })).toHaveLength(1);
    expect(preflightWarnings({ body: `${BODY}\n## Preflight\nTBD\n` })).toHaveLength(1);
    expect(preflightWarnings({ body: `${BODY}\n## Preflight\n- related: 12 passed\n` })).toEqual(
      []
    );
  });
  it('checkPrBody (the failing check) is unchanged: a body without Preflight is still ok', () => {
    expect(checkPrBody({ body: BODY, title: 'feat: x' })).toEqual([]);
  });
  it('the CLI prints it as a warning, not as a problem', () => {
    const src = read('.github/pr-quality/pr-body-check.mjs');
    expect(src).toContain('::warning::pr-body (Preflight, warn-only)');
    expect(src).not.toMatch(/problems\.push\(\.\.\.preflightWarnings/);
  });
});

describe('the repo-wide guard list', () => {
  const listed = listedRepoWideGuards();
  it('names the two guards that ejected #1488, and every entry exists', () => {
    expect(listed).toContain('tests/unit/admin-button-system.test.ts');
    expect(listed).toContain('tests/unit/brand-name-never-bare.test.ts');
    for (const f of listed) expect(existsSync(join(ROOT, f)), f).toBe(true);
  });
  it('every PR run selects them, whatever the diff touched (also with an unrelated one-file change)', () => {
    const picked = repoWideTests(['apps/web/src/lib/some-file.ts']);
    for (const f of listed) expect(picked).toContain(f);
    const r = select(
      ['apps/web/src/lib/some-file.ts'],
      () => [],
      undefined,
      () => listed
    );
    if (r.mode === 'related') for (const f of listed) expect(r.files).toContain(f);
  });
  it('the parser ignores comments and blank lines', () => {
    expect(listedRepoWideGuards(() => '# c\n\n a.test.ts  # note\nb.test.ts\n')).toEqual([
      'a.test.ts',
      'b.test.ts',
    ]);
  });
});

describe('scripts/ci/preflight.sh', () => {
  const sh = read('scripts/ci/preflight.sh');
  const code = sh
    .split('\n')
    .filter(l => !/^\s*#/.test(l) && !/^\s*echo /.test(l))
    .join('\n');
  it('is executable and runs the four cheap steps', () => {
    expect(statSync(join(ROOT, 'scripts/ci/preflight.sh')).mode & 0o111).not.toBe(0);
    expect(code).toContain('scripts/ci/pr-unit-select.mjs');
    expect(code).toContain('vitest related');
    expect(code).toContain('tests/repo-wide-guards.txt');
    expect(code).toContain('.github/pr-quality/pr-body-check.mjs');
    expect(sh).toContain('HEAVY-ON-CI-1216');
  });
  it('never runs a heavy suite (workerd, workers-do, builds, startup budget, host-lock waits)', () => {
    for (const heavy of [
      'vitest.workers',
      'cf:test',
      'cf:dry-run',
      'worker-startup-budget',
      'host-lock',
      'npm run build',
      'stryker',
    ])
      expect(code, heavy).not.toContain(heavy);
  });
  it('is NOT part of the pre-push hook (MAC-LIGHT-1: pre-push stays light)', () => {
    for (const hook of ['.husky/pre-push', 'scripts/foundation/pre-push-gate.sh'])
      if (existsSync(join(ROOT, hook))) expect(read(hook)).not.toContain('preflight.sh');
  });
});

describe('preflight.sh cannot be read as green when it was not', () => {
  const sh = read('scripts/ci/preflight.sh');
  it('fails on vitest "Unhandled Errors" even when every test passed (a green exit hid one on #1532)', () => {
    expect(sh).toContain('Unhandled Errors');
    expect(sh).toMatch(/unhandled=.*grep/s);
  });
  it('says loudly in its LAST line when the related run was skipped (diff is full), so nobody reads it as green', () => {
    const lines = sh.trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe('exit "$fail"');
    expect(sh).toMatch(/PREFLIGHT INCOMPLETE/);
    expect(sh).toMatch(/related_skipped=1/);
    // the final summary is printed before `exit`, on the last output line
    expect(sh.indexOf('PREFLIGHT INCOMPLETE')).toBeGreaterThan(sh.indexOf('# 4. the reminder'));
  });
});

/** The slow scanners (tests/repo-wide-slow.txt): preflight never runs them. */
const listedSlow = (): string[] =>
  read('tests/repo-wide-slow.txt')
    .split('\n')
    .map(l => l.replace(/#.*/, '').trim())
    .filter(Boolean);

describe('preflight.sh run for real against a fake vitest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'preflight-'));
  const fake = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  // `gh` must not reach the network; `npx vitest ...` is the fake run
  fake('gh', 'exit 1');
  const run = (npxBody: string) => {
    fake('npx', npxBody);
    // --base HEAD: an empty diff, so the related run is skipped (full) and only the guards step runs the fake
    const r = spawnSync('bash', ['scripts/ci/preflight.sh', '--base', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    return { code: r.status, out: r.stdout + r.stderr, last: r.stdout.trimEnd().split('\n').pop() };
  };

  it('a run that exits 0 but prints "Unhandled Errors" fails preflight', () => {
    const r = run('echo " Test Files  1 passed (1)"; echo "⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯"; exit 0');
    expect(r.code).toBe(1);
    expect(r.out).toContain('vitest reported Unhandled Errors');
    expect(r.last).toMatch(/^PREFLIGHT FAILED/);
  });

  it('a clean run is not failed for it, and the skipped related run is said loudly in the last line', () => {
    const r = run('echo " Test Files  1 passed (1)"; exit 0');
    expect(r.out).not.toContain('Unhandled Errors');
    expect(r.code).toBe(0);
    expect(r.last).toMatch(/^PREFLIGHT INCOMPLETE/);
    expect(r.last).toContain('NOT green');
  });

  it('with the related run skipped it names the guards that did NOT run (the slow scanners) and says the full unit run is CI', () => {
    const r = run('echo " Test Files  1 passed (1)"; exit 0');
    const slow = listedSlow();
    expect(slow.length).toBeGreaterThan(0);
    expect(r.out).toMatch(/guards NOT run here/);
    for (const f of slow) expect(r.out, f).toContain(f);
    expect(r.out).toContain('every other unit test');
    // said before the last line, which stays the PREFLIGHT INCOMPLETE summary
    expect(r.out.indexOf('guards NOT run here')).toBeLessThan(
      r.out.indexOf('PREFLIGHT INCOMPLETE')
    );
  });

  it('a failing run still fails', () => {
    expect(run('echo " Tests  1 failed"; exit 1').code).toBe(1);
  });

  it('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});
