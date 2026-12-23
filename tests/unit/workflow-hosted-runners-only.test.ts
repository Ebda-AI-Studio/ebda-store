/** Every Store workflow job must have a GitHub-hosted fallback, including scheduled and deploy jobs. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const GITHUB_DIR = path.join(ROOT, '.github');

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

const WORKFLOWS = path.join(GITHUB_DIR, 'workflows');
const workflowFiles = fs.readdirSync(WORKFLOWS).filter(f => /\.ya?ml$/.test(f));

/** Every `runs-on:` value, with its file and line (comments excluded). */
function runsOnValues(): Array<{ file: string; line: number; value: string }> {
  return workflowFiles.flatMap(file =>
    fs
      .readFileSync(path.join(WORKFLOWS, file), 'utf8')
      .split('\n')
      .map((text, i) => ({ text, line: i + 1 }))
      .filter(({ text }) => /^\s{2,}runs-on:\s*\S/.test(text))
      .map(({ text, line }) => ({
        file,
        line,
        value: text.replace(/^\s*runs-on:\s*/, '').trim(),
      }))
  );
}

describe('every workflow job falls back to a GitHub-hosted runner', () => {
  it('reads the workflow jobs, including scheduled, deploy and pull request jobs', () => {
    expect(workflowFiles).toEqual(
      expect.arrayContaining(['ci.yml', 'gitleaks.yml', 'semgrep.yml', 'cf-api-deploy.yml'])
    );
    expect(runsOnValues().length).toBeGreaterThan(10);
  });

  it('accepts only the heavy or light Ubuntu fallback, never a self-hosted label or group', () => {
    // Parse YAML rather than grepping lines: block lists, inline maps and quoted keys must count.
    const hosted = new Set<unknown>([
      `\${{ fromJSON(vars.EBDA_RUNS_ON || '["ubuntu-24.04"]') }}`,
      `\${{ fromJSON(vars.EBDA_LIGHT_RUNS_ON || vars.EBDA_RUNS_ON || '["ubuntu-24.04"]') }}`,
    ]);
    const invalid = workflowFiles.flatMap(file => {
      const workflow = yaml.load(fs.readFileSync(path.join(WORKFLOWS, file), 'utf8')) as {
        jobs: Record<string, { uses?: string; 'runs-on'?: unknown }>;
      };
      return Object.entries(workflow.jobs).flatMap(([job, config]) => {
        if (config.uses && !Object.hasOwn(config, 'runs-on')) return [];
        if (hosted.has(config['runs-on'])) return [];
        return [`${file}:${job} -> ${JSON.stringify(config['runs-on'])}`];
      });
    });
    expect(invalid).toEqual([]);
  });
});

describe('the retired Umbra route is gone (Umbra retired by Ahmad 2026-11-14)', () => {
  it('no workflow mentions the ci-umbra label or the umbra-ebda runner label', () => {
    for (const f of workflowFiles) {
      const raw = fs.readFileSync(path.join(WORKFLOWS, f), 'utf8');
      expect(raw, f).not.toMatch(/ci-umbra|umbra-ebda/);
    }
  });
});

describe('nothing under .github mentions a self-hosted runner or its switches', () => {
  // Comments are prose and may explain WHY a switch is gone; only code counts.
  const FORBIDDEN = [
    /self-hosted/i,
    /USE_SELF_HOSTED/,
    /SCHEDULED_ON_CLOUD/,
    /force_cloud/,
    /\bumbra\b/i,
    /\bwsl2?\b/i,
    new RegExp('fw' + 'b-ci', 'i'),
  ];

  const files = walk(GITHUB_DIR).filter(f => /\.(ya?ml|mjs|js|sh|md|json)$/.test(f));

  it('scans a non-empty file set', () => {
    expect(files.length).toBeGreaterThan(4);
  });

  // Ruling CI-NODE-MODULES-1 (Umbra-only CI, Ahmad 2026-11-03): the npm-ci composite action may branch on
  // `runner.environment == 'self-hosted'` to reuse node_modules on the runner. That exact expression in that one
  // file is the only exemption; a runs-on label, the old switches or any other self-hosted mention still fails.
  const EXEMPT: Record<string, RegExp> = {
    '.github/actions/npm-ci/action.yml': /runner\.environment\s*==\s*'self-hosted'/g,
  };

  it.each(files.map(f => [path.relative(ROOT, f), f] as const))('%s', (_rel, file) => {
    let code = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(l => !/^\s*#/.test(l))
      .join('\n');
    const exempt = EXEMPT[_rel.split(path.sep).join('/')];
    if (exempt) code = code.replace(exempt, '');
    for (const re of FORBIDDEN) {
      expect(code, `${_rel} matches ${re}`).not.toMatch(re);
    }
  });

  it('the vars/runner switches are absent from every workflow, comments included', () => {
    for (const f of workflowFiles) {
      const raw = fs.readFileSync(path.join(WORKFLOWS, f), 'utf8');
      expect(raw, f).not.toMatch(
        /vars\.USE_SELF_HOSTED|vars\.SCHEDULED_ON_CLOUD|inputs\.force_cloud/
      );
    }
  });
});

describe('light jobs route to the light runners, heavy jobs never do (Ruling HOST-RUNNERS-2)', () => {
  const LIGHT_EXPR = 'vars.EBDA_LIGHT_RUNS_ON';
  const lightLines = runsOnValues().filter(r => r.value.includes(LIGHT_EXPR));
  it('the light set is exactly the listed cheap jobs', () => {
    const jobAt = (file: string, line: number) => {
      const lines = fs.readFileSync(path.join(WORKFLOWS, file), 'utf8').split('\n').slice(0, line);
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = /^  ([a-z0-9_-]+):\s*$/.exec(lines[i]);
        if (m) return `${file}:${m[1]}`;
      }
      return `${file}:?`;
    };
    expect(lightLines.map(r => jobAt(r.file, r.line)).sort()).toEqual(
      [
        'ai-review-request.yml:request',
        'ai-review.yml:classify',
        'ai-review.yml:review',
        'ai-review.yml:target',
        'ai-review.yml:verdict',
        'baseline-shrink.yml:shrink',
        'blast-radius.yml:blast-radius',
        'cf-accounts-deploy.yml:deploy',
        'cf-accounts-deploy.yml:notify-failure',
        'cf-accounts-deploy.yml:notify-plan-failure',
        'cf-admin-deploy.yml:notify-plan-failure',
        'cf-api-deploy.yml:notify-plan-failure',
        'cf-company-deploy.yml:notify-plan-failure',
        'cf-docs-deploy.yml:notify-plan-failure',
        'cf-help-deploy.yml:notify-plan-failure',
        'cf-marketing-deploy.yml:notify-plan-failure',
        'cf-orders-deploy.yml:notify-plan-failure',
        'cf-status-deploy.yml:notify-plan-failure',
        'cf-web-deploy.yml:notify-plan-failure',
        'cf-accounts-deploy.yml:plan',
        'cf-admin-deploy.yml:deploy',
        'cf-admin-deploy.yml:notify-failure',
        'cf-admin-deploy.yml:plan',
        'cf-api-deploy.yml:deploy',
        'cf-api-deploy.yml:notify-failure',
        'cf-api-deploy-verify.yml:verify',
        'cf-api-deploy.yml:order',
        'cf-api-deploy.yml:plan',
        'cf-deploy-gap.yml:check',
        'cf-demo-assets-publish.yml:notify-failure',
        'cf-demo-assets-publish.yml:publish',
        'cf-demo-assets-publish.yml:repoint-apply',
        'cf-demo-assets-publish.yml:repoint-dry',
        'cf-demo-masters-generate.yml:masters',
        'cf-company-deploy.yml:deploy',
        'cf-company-deploy.yml:notify-failure',
        'cf-company-deploy.yml:plan',
        'cf-docs-deploy.yml:deploy',
        'cf-docs-deploy.yml:notify-failure',
        'cf-docs-deploy.yml:plan',
        'cf-help-deploy.yml:deploy',
        'cf-help-deploy.yml:notify-failure',
        'cf-help-deploy.yml:plan',
        'cf-marketing-deploy.yml:deploy',
        'cf-marketing-deploy.yml:notify-failure',
        'cf-marketing-deploy.yml:plan',
        'cf-media-cors.yml:apply',
        'cf-orders-deploy.yml:deploy',
        'cf-orders-deploy.yml:notify-failure',
        'cf-orders-deploy.yml:plan',
        'cf-status-deploy.yml:deploy',
        'cf-status-deploy.yml:notify-failure',
        'cf-status-deploy.yml:plan',
        'cf-web-deploy.yml:deploy',
        'cf-web-deploy.yml:notify-failure',
        'cf-web-deploy.yml:plan',
        'ci-full-pr.yml:cancel-dead-runs',
        'ci-full-pr.yml:dispatch',
        'ci.yml:app-builds',
        'ci.yml:changed-tests-ran',
        'ci.yml:changes',
        'ci.yml:guards',
        'ci.yml:lint',
        'ci.yml:merge-queue-gate',
        'ci.yml:notify-failure',
        'ci.yml:tap-targets-gate',
        'ci.yml:tested-tree',
        'ci.yml:typecheck',
        'ci.yml:unit-gate',
        'deploy-change-label.yml:deploy-label',
        'deploy-change-label.yml:label-status',
        'gitleaks.yml:notify-failure',
        'gitleaks.yml:scan',
        'headers-live.yml:probe',
        'migration-guard.yml:migration-guard',
        'notify-scheduled-failure.yml:notify',
        'pr-quality.yml:pr-body',
        'pr-quality.yml:slop-baselines',
        'pr-quality.yml:capability-ratchet',
      ].sort()
    );
  });
  it('no light job takes the heavy lock or a per-job database', () => {
    const ci = fs.readFileSync(path.join(WORKFLOWS, 'ci.yml'), 'utf8');
    for (const job of ['changes', 'guards', 'unit-gate', 'app-builds', 'tap-targets-gate']) {
      const start = ci.indexOf(`\n  ${job}:\n`);
      const next = ci.slice(start + 1).search(/\n  [a-z0-9_-]+:\n/);
      const body = ci.slice(start, next < 0 ? undefined : start + 1 + next);
      expect(body, job).not.toMatch(/heavy-lock\.sh|ci-services\.sh/);
    }
  });
});
