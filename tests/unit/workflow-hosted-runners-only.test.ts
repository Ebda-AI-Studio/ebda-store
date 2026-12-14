/**
 * The repo's runner-policy guard. Every `runs-on` is a repo variable with a fallback for the day the variable is missing, never a bare label:
 * - a workflow that runs on `pull_request` falls back to the hosted `["ubuntu-24.04"]`, because it runs code of people outside, and that may
 *   not land on our own machine (Ruling PR-FALLBACK-HOSTED-1; this repo is public, hosted minutes are free);
 * - every other workflow falls back to a Mac label: heavy `["self-hosted","ebda-mac"]`, light `["ebda-mac-light"]` (Ruling NO-HOSTED-RUNNERS-1).
 */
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

/** Does this workflow run on a pull request, so on code of people outside? */
function runsOnPr(source: string): boolean {
  const on = (yaml.load(source) as { on?: unknown }).on ?? {};
  const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
  return events.some(e => /^pull_request(_target)?$/.test(String(e)));
}

describe('every workflow job has the fallback of its kind', () => {
  it('actually reads the workflows (the walk is not silently empty)', () => {
    expect(workflowFiles).toEqual(
      expect.arrayContaining(['ci.yml', 'gitleaks.yml', 'semgrep.yml', 'blast-radius.yml'])
    );
    expect(runsOnValues().length).toBeGreaterThan(10);
  });

  // Heavy jobs read EBDA_RUNS_ON; light ones EBDA_LIGHT_RUNS_ON first (Ruling HOST-RUNNERS-2).
  const heavy = (fallback: string) => `\${{ fromJSON(vars.EBDA_RUNS_ON || '${fallback}') }}`;
  const light = (fallback: string) =>
    `\${{ fromJSON(vars.EBDA_LIGHT_RUNS_ON || vars.EBDA_RUNS_ON || '${fallback}') }}`;
  const HOSTED = '["ubuntu-24.04"]';
  const PR_FORMS = [heavy(HOSTED), light(HOSTED)];
  const OTHER_FORMS = [heavy('["self-hosted","ebda-mac"]'), light('["ebda-mac-light"]')];

  /** Runs on a pull request and still has the Mac fallback: its file is being changed in PR #1390. Goes with that line, never grows. */
  const STILL_MAC = ['first-shop-journey.yml'];

  const onPr = new Set(
    workflowFiles.filter(f => runsOnPr(fs.readFileSync(path.join(WORKFLOWS, f), 'utf8')))
  );
  const wrong = (values: ReturnType<typeof runsOnValues>, forms: string[]) =>
    values.filter(r => !forms.includes(r.value));
  const show = (values: ReturnType<typeof runsOnValues>) =>
    values.map(r => `${r.file}:${r.line} -> ${r.value}`);

  it('knows which workflows run on a pull request', () => {
    expect([...onPr]).toEqual(expect.arrayContaining(['ci.yml', 'gitleaks.yml', 'pr-quality.yml']));
    for (const f of ['cf-api-deploy.yml', 'semgrep.yml', 'ai-review.yml'])
      expect(onPr.has(f), f).toBe(false);
    expect(runsOnPr('on: pull_request')).toBe(true);
    expect(runsOnPr('on: [push, pull_request_target]')).toBe(true);
    expect(runsOnPr('on: [push]')).toBe(false);
  });
  it('a workflow that runs on a pull request falls back to the hosted machine', () => {
    const bad = wrong(
      runsOnValues().filter(r => onPr.has(r.file)),
      PR_FORMS
    );
    expect(show(bad.filter(r => !STILL_MAC.includes(r.file)))).toEqual([]);
    expect([...new Set(bad.map(r => r.file))], 'STILL_MAC holds a file that is right now').toEqual(
      STILL_MAC
    );
  });
  it('every other workflow falls back to a Mac label and names no hosted image', () => {
    const values = runsOnValues().filter(r => !onPr.has(r.file));
    expect(show(wrong(values, OTHER_FORMS))).toEqual([]);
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
    // Ruling NO-HOSTED-RUNNERS-1: the heavy Mac fallback label set is the other allowed self-hosted mention in code (exact string).
    code = code.split(`'["self-hosted","ebda-mac"]'`).join('');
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
        'cf-accounts-deploy.yml:plan',
        'cf-admin-deploy.yml:deploy',
        'cf-admin-deploy.yml:notify-failure',
        'cf-admin-deploy.yml:plan',
        'cf-api-deploy.yml:deploy',
        'cf-api-deploy.yml:notify-failure',
        'cf-api-deploy-verify.yml:verify',
        'cf-api-deploy.yml:order',
        'cf-api-deploy.yml:plan',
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
        'ci-full-pr.yml:dispatch',
        'ci.yml:app-builds',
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
        'gitleaks.yml:notify-failure',
        'gitleaks.yml:scan',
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
