/**
 * Canon D07-011 / register row 925: deploy-verify.mjs (the foundation's outside proof of a deploy) existed in scripts/foundation but ran
 * nowhere. cf-api-deploy-verify.yml runs it after the API deploy. This pins that wiring: remove the workflow, the trigger, the script call or
 * a flag and CI fails. (The script's own checks are pinned by the foundation; this repo only consumes it, never copies it.)
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';

const ROOT = join(__dirname, '../..');
const WF = join(ROOT, '.github/workflows/cf-api-deploy-verify.yml');
const wf = yaml.load(readFileSync(WF, 'utf8')) as any;
const deploy = yaml.load(
  readFileSync(join(ROOT, '.github/workflows/cf-api-deploy.yml'), 'utf8')
) as any;

describe('the API deploy is verified from outside by the foundation deploy-verify script', () => {
  it('the vendored script exists (consumed, not copied: it is in foundation.lock.json)', () => {
    expect(existsSync(join(ROOT, 'scripts/foundation/deploy-verify.mjs'))).toBe(true);
    const lock = JSON.parse(readFileSync(join(ROOT, 'foundation.lock.json'), 'utf8'));
    expect(Object.keys(lock.files)).toContain('scripts/foundation/deploy-verify.mjs');
  });

  it('runs on a schedule and on demand, never from a PR-adjacent trigger (it holds the deploy secret)', () => {
    expect(Object.keys(wf.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(wf.on.schedule[0].cron).toMatch(/^\d+ \*\/\d+ \* \* \*$/);
  });

  it('proves the four checks against the API Worker, with the deploy run, the commit and the live crons', () => {
    const steps = wf.jobs.verify.steps as Array<{ run?: string; id?: string; if?: string }>;
    const call = steps.find(s =>
      String(s.run ?? '').includes('scripts/foundation/deploy-verify.mjs')
    );
    expect(call).toBeTruthy();
    const cmd = String(call!.run).replace(/\s+/g, ' ');
    for (const part of [
      '--base https://api.ebda.app',
      '--expect "$RUN_SHA"',
      '--repo "$GITHUB_REPOSITORY"',
      '--workflow .github/workflows/cf-api-deploy.yml',
      '--worker ebda-api',
      '--wrangler apps/api/wrangler.jsonc',
    ])
      expect(cmd).toContain(part);
    // deploy-verify matches --workflow as a SUBSTRING of each run's name and path. It must not match this verify workflow itself,
    // or the check sees its own in-progress run and fails (2026-12-15 run 49560389645: "deploy job green: ... in_progress/none").
    const needle = cmd.match(/--workflow (\S+)/)![1].toLowerCase();
    expect('.github/workflows/cf-api-deploy-verify.yml'.includes(needle)).toBe(false);
    expect(String(wf.name).toLowerCase().includes(needle)).toBe(false);
    expect('.github/workflows/cf-api-deploy.yml'.includes(needle)).toBe(true);
    // not continue-on-error: a failed check is a red run
    expect((call as any)['continue-on-error']).toBeUndefined();
  });

  it('expects the commit the last deploy JOB shipped, and is red when none ever did', () => {
    const steps = wf.jobs.verify.steps as Array<{ run?: string; id?: string }>;
    const last = steps.find(s => s.id === 'last')!;
    expect(last.run).toContain('select(.name == "deploy")');
    expect(last.run).toContain('actions/workflows/cf-api-deploy.yml/runs');
    expect(last.run).toContain('exit 1');
    expect(deploy.jobs.deploy).toBeTruthy(); // the job name the gate looks for
  });

  it('gets Cloudflare read access the way the deploy does, and the repo token for the run list', () => {
    const env = wf.jobs.verify.env;
    expect(env.GH_TOKEN).toBe('${{ github.token }}');
    expect(env.CLOUDFLARE_API_TOKEN).toBe('${{ secrets.CLOUDFLARE_API_TOKEN }}');
    expect(wf.permissions.actions).toBe('read');
    expect(wf.jobs.verify.environment).toBe('production');
  });
});
