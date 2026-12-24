// @repo-wide-guard
/**
 * Storefront script weight (register row 3701). The vendored check adds up the gzip size of every script the web build emits; CI runs
 * it after each web build. The limit in script-weight.json is the size CI read on this pull request (1,478,465 bytes) plus 7 %.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const CHECK = path.join(ROOT, 'scripts/foundation/script-weight-check.mjs');
const temp = mkdtempSync(path.join(tmpdir(), 'script-weight-web-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function run(args: string[]): { code: number; out: string } {
  try {
    // no job summary: the made-up sizes below must not show up as a result of this pull request
    const env = { ...process.env, GITHUB_STEP_SUMMARY: '' };
    return {
      code: 0,
      out: execFileSync('node', [CHECK, ...args], { env, encoding: 'utf8', stdio: 'pipe' }),
    };
  } catch (err) {
    const e = err as { status: number; stdout: string };
    return { code: e.status, out: e.stdout };
  }
}

describe('a page that grows past the limit fails the check', () => {
  const chunks = path.join(temp, 'apps/web/.next/static/chunks');
  const config = path.join(temp, 'script-weight.json');
  mkdirSync(chunks, { recursive: true });
  writeFileSync(
    config,
    JSON.stringify({ web: { dir: 'apps/web/.next/static', budgetGzipBytes: 100_000 } })
  );
  // random bytes do not compress, so the gzip size is the file size plus a few dozen bytes
  writeFileSync(path.join(chunks, 'shared.js'), randomBytes(60_000));

  it('passes under the limit, then fails once a page adds scripts past it', () => {
    expect(run(['--config', config]).code).toBe(0);
    writeFileSync(path.join(chunks, 'new-page.js'), randomBytes(60_000));
    const grown = run(['--config', config]);
    expect(grown.code).toBe(1);
    expect(grown.out).toContain('-> fail');
  });

  it('fails when there is no build to measure', () => {
    expect(run(['--measure', path.join(temp, 'nothing-here')]).code).toBe(1);
  });
});

describe('CI holds the storefront to its limit after every web build', () => {
  type Step = { name?: string; run?: string; if?: string };
  const ci = yaml.load(readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: Record<string, { steps: Step[] }>;
  };

  it.each([
    ['worker-dry-run', 'bash scripts/cf-build.sh'],
    ['app-build', 'bash scripts/cf-build.sh'],
    ['build', 'npm run build'],
  ])('%s', (job, build) => {
    const steps = ci.jobs[job]!.steps;
    const built = steps.findIndex(s => s.run?.startsWith(build) && !s.run.includes('-w packages/'));
    const weighed = steps.findIndex(s => s.run?.includes('script-weight-check.mjs'));
    expect(built).toBeGreaterThanOrEqual(0);
    expect(weighed).toBeGreaterThan(built);
    expect(steps[weighed]!.run).toContain('--config script-weight.json');
  });

  it('the limit is set on the storefront build output', () => {
    const { web } = JSON.parse(readFileSync(path.join(ROOT, 'script-weight.json'), 'utf8'));
    expect(web.dir).toBe('apps/web/.next/static');
    expect(web.budgetGzipBytes).toBeGreaterThan(0);
    expect(web.budgetGzipBytes).toBeLessThanOrEqual(1_650_000);
  });
});
