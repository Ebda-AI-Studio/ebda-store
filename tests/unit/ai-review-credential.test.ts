/**
 * Ruling AI-REVIEW-CI-1 (credential switch): the repo variable AI_REVIEW_CREDENTIAL picks the secret the AI review uses.
 * unset / empty / `subscription` = CLAUDE_CODE_OAUTH_TOKEN (as before); `api` = ANTHROPIC_API_KEY; anything else fails closed.
 * These tests run the REAL shell of the two workflow steps with a fake `claude` that records which variables it received.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const WF_FILE = path.resolve(__dirname, '../../.github/workflows/ai-review.yml');
type Step = { name?: string; run?: string; env?: Record<string, string> };
const wf = yaml.load(readFileSync(WF_FILE, 'utf8')) as { jobs: { review: { steps: Step[] } } };
const steps = wf.jobs.review.steps;
const find = (name: string): Step => {
  const s = steps.find(x => x.name?.startsWith(name));
  if (!s?.run) throw new Error(`step not found: ${name}`);
  return s;
};
const requireStep = find('Require the Claude credential');
const reviewStep = find('Review the diff');

// the step's empty-array expansion ("${model[@]}" under set -u) needs bash 4+, as on the runners; macOS /bin/bash is 3.2
const BASH = existsSync('/opt/homebrew/bin/bash') ? '/opt/homebrew/bin/bash' : 'bash';
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ai-review-cred-'));
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, '.github/ai-review'), { recursive: true });
  writeFileSync(path.join(dir, '.github/ai-review/prompt.md'), 'prompt');
  // the step reads the schema and runs the REAL verdict check on the fake CLI's output
  for (const f of ['verdict.schema.json', 'verdict.mjs'])
    copyFileSync(
      path.resolve(__dirname, '../../.github/ai-review', f),
      path.join(dir, '.github/ai-review', f)
    );
  writeFileSync(path.join(dir, 'pr.diff'), 'diff');
  // fake CLI: records whether each variable is SET (even empty) or unset, never the value
  writeFileSync(
    path.join(dir, 'bin/claude'),
    '#!/bin/sh\nprintf "oauth=%s api=%s\\n" "${CLAUDE_CODE_OAUTH_TOKEN+set}" "${ANTHROPIC_API_KEY+set}" >> "$SEEN"\necho "{\\"is_error\\":false,\\"structured_output\\":{\\"summary\\":\\"ok\\",\\"findings\\":[]}}"\n'
  );
  // `timeout` is not on every dev machine: a shim keeps the step's own command line unchanged
  writeFileSync(path.join(dir, 'bin/timeout'), '#!/bin/sh\nshift\nexec "$@"\n');
  chmodSync(path.join(dir, 'bin/claude'), 0o755);
  chmodSync(path.join(dir, 'bin/timeout'), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(step: Step, env: Record<string, string>) {
  const seen = path.join(dir, 'seen.txt');
  writeFileSync(seen, '');
  let status = 0;
  let out = '';
  try {
    out = execFileSync(BASH, ['-e', '-c', step.run as string], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`,
        SEEN: seen,
        CLAUDE_OUTPUT: path.join(dir, 'out.json'),
        ...env,
      },
    });
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    status = err.status;
    out = `${err.stdout}${err.stderr}`;
  }
  return { status, out, seen: readFileSync(seen, 'utf8') };
}

const OAUTH = 'oauth-secret-value-1';
const KEY = 'api-secret-value-2';
const both = { CLAUDE_CODE_OAUTH_TOKEN: OAUTH, ANTHROPIC_API_KEY: KEY };

describe('Require the Claude credential', () => {
  it.each([
    ['unset', {}],
    ['empty', { AI_REVIEW_CREDENTIAL: '' }],
    ['subscription', { AI_REVIEW_CREDENTIAL: 'subscription' }],
  ])('%s = subscription: needs only the OAuth token', (_n, v) => {
    const ok = run(requireStep, { ...v, CLAUDE_CODE_OAUTH_TOKEN: OAUTH });
    expect(ok.status).toBe(0);
    expect(ok.out).toContain('AI review credential mode: subscription');
    const bad = run(requireStep, { ...v, ANTHROPIC_API_KEY: KEY });
    expect(bad.status).not.toBe(0);
    expect(bad.out).toContain('CLAUDE_CODE_OAUTH_TOKEN is not set');
    expect(bad.out).toContain('gh secret set CLAUDE_CODE_OAUTH_TOKEN -R');
  });
  it('api needs ANTHROPIC_API_KEY and names it with the command to set it', () => {
    const ok = run(requireStep, { AI_REVIEW_CREDENTIAL: 'api', ANTHROPIC_API_KEY: KEY });
    expect(ok.status).toBe(0);
    expect(ok.out).toContain('AI review credential mode: api');
    const bad = run(requireStep, { AI_REVIEW_CREDENTIAL: 'api', CLAUDE_CODE_OAUTH_TOKEN: OAUTH });
    expect(bad.status).not.toBe(0);
    expect(bad.out).toContain('ANTHROPIC_API_KEY is not set');
    expect(bad.out).toContain('gh secret set ANTHROPIC_API_KEY -R');
  });
  it('any other value fails closed, even with both secrets present', () => {
    for (const v of ['API', 'oauth', 'both', ' api']) {
      const r = run(requireStep, { AI_REVIEW_CREDENTIAL: v, ...both });
      expect(r.status, v).not.toBe(0);
      expect(r.out).toContain('AI_REVIEW_CREDENTIAL must be');
    }
  });
  it('never prints a secret value', () => {
    for (const v of ['', 'api', 'bad']) {
      const r = run(requireStep, { AI_REVIEW_CREDENTIAL: v, ...both });
      expect(r.out).not.toContain(OAUTH);
      expect(r.out).not.toContain(KEY);
    }
  });
});

describe('Review the diff: only the chosen credential reaches claude', () => {
  it('default (unset or empty) and subscription: only the OAuth token, API key unset', () => {
    for (const v of [{}, { AI_REVIEW_CREDENTIAL: '' }, { AI_REVIEW_CREDENTIAL: 'subscription' }]) {
      const r = run(reviewStep, { ...v, ...both });
      expect(r.status, r.out).toBe(0);
      expect(r.seen).toBe('oauth=set api=\n');
      expect(r.out).toContain('AI review credential mode: subscription');
    }
  });
  it('api: only the API key, OAuth token unset', () => {
    const r = run(reviewStep, { AI_REVIEW_CREDENTIAL: 'api', ...both });
    expect(r.status, r.out).toBe(0);
    expect(r.seen).toBe('oauth= api=set\n');
    expect(r.out).toContain('AI review credential mode: api');
  });
  it('an EMPTY other credential is unset too, not passed empty', () => {
    const r = run(reviewStep, {
      AI_REVIEW_CREDENTIAL: 'api',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      ANTHROPIC_API_KEY: KEY,
    });
    expect(r.seen).toBe('oauth= api=set\n');
  });
  it('api without a key fails and never falls back to the subscription token', () => {
    const r = run(reviewStep, { AI_REVIEW_CREDENTIAL: 'api', CLAUDE_CODE_OAUTH_TOKEN: OAUTH });
    expect(r.status).not.toBe(0);
    expect(r.seen).toBe('');
  });
  it('subscription without a token fails and never falls back to the API key', () => {
    const r = run(reviewStep, { ANTHROPIC_API_KEY: KEY });
    expect(r.status).not.toBe(0);
    expect(r.seen).toBe('');
  });
  it('a bad value fails and claude is never started', () => {
    const r = run(reviewStep, { AI_REVIEW_CREDENTIAL: 'both', ...both });
    expect(r.status).not.toBe(0);
    expect(r.seen).toBe('');
  });
  it('never prints a secret value', () => {
    const r = run(reviewStep, { AI_REVIEW_CREDENTIAL: 'api', ...both });
    expect(r.out).not.toContain(OAUTH);
    expect(r.out).not.toContain(KEY);
  });
});

describe('where the secrets are wired', () => {
  it('the review job only: the credential variable and both secrets reach exactly the two steps that need them', () => {
    const withKey = steps.filter(s => JSON.stringify(s.env ?? {}).includes('ANTHROPIC_API_KEY'));
    expect(withKey.map(s => s.name)).toEqual([requireStep.name, reviewStep.name]);
    const raw = readFileSync(WF_FILE, 'utf8');
    expect(raw.match(/secrets\.ANTHROPIC_API_KEY/g)?.length).toBe(2);
    expect(raw.match(/secrets\.CLAUDE_CODE_OAUTH_TOKEN/g)?.length).toBe(2);
    // no tools for the reviewer, and the verdict forced through the schema (a '*' deny also denies the structured-output call)
    expect(reviewStep.run).toContain('--tools ""');
    expect(reviewStep.run).toContain('--json-schema "$schema"');
    expect(reviewStep.run).not.toContain('--disallowedTools');
  });
});
