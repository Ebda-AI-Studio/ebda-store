/**
 * Code of a fork may not reach our own machine. A job that runs on `pull_request` and falls back to a self-hosted label (the form
 * workflow-hosted-runners-only.test.ts demands) carries the condition below, so it stays closed also when the runner variable is missing.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(__dirname, '../../.github/workflows');
const SAME_REPO = 'github.event.pull_request.head.repo.full_name == github.repository';
/** The condition alone, with the event in front of it, or joined to others by `&&` only: an `||` beside it could open the job again. */
const closed = (cond: unknown) => {
  const c = String(cond ?? '')
    .replace(/\$\{\{|\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (c === `github.event_name != 'pull_request' || ${SAME_REPO}`) return true;
  // what stands in brackets cannot open the job: take it away, innermost first
  let outside = c;
  for (let before = ''; before !== outside; ) {
    before = outside;
    outside = outside.replace(/\([^()]*\)/g, '');
  }
  return outside.includes(SAME_REPO) && !outside.includes('||');
};

type Workflow = {
  on?: unknown;
  jobs: Record<string, { if?: unknown; 'runs-on'?: unknown }>;
};
/** The jobs of one workflow that a pull request of a fork could start on our own machine. */
function open(source: string): string[] {
  const w = yaml.load(source) as Workflow;
  const on = w.on ?? {};
  const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
  if (!events.some(e => /^pull_request(_target)?$/.test(String(e)))) return [];
  return Object.entries(w.jobs)
    .filter(([, j]) => /self-hosted|ebda-mac/.test(JSON.stringify(j['runs-on'] ?? '')))
    .filter(([, j]) => !closed(j.if))
    .map(([name]) => name);
}

/** Workflows that were open when this guard came (2026-12-08): number of jobs, may only go down. A workflow that is not listed has none. */
const KNOWN: Record<string, number> = {
  'ai-review-request.yml': 1,
  'blast-radius.yml': 1,
  'ci.yml': 25,
  'deploy-change-label.yml': 1,
  'first-shop-journey.yml': 1,
  'gitleaks.yml': 2,
  'migration-guard.yml': 1,
  'pr-quality.yml': 3,
};

describe('code of a fork and our own machine', () => {
  const found = Object.fromEntries(
    readdirSync(DIR)
      .filter(f => /\.ya?ml$/.test(f))
      .map(f => [f, open(readFileSync(path.join(DIR, f), 'utf8'))] as const)
      .filter(([, jobs]) => jobs.length)
  );
  it('no workflow has more open jobs than listed', () => {
    const more = Object.entries(found).filter(([f, jobs]) => jobs.length > (KNOWN[f] ?? 0));
    expect(Object.fromEntries(more)).toEqual({});
  });
  it('the list holds no number that is too high', () => {
    expect(
      Object.entries(KNOWN).filter(([f, n]) => (found[f]?.length ?? 0) < n),
      'lower these numbers'
    ).toEqual([]);
  });
  it('the Safari workflow is closed, and the guard sees it when the condition goes', () => {
    const source = readFileSync(path.join(DIR, 'safari.yml'), 'utf8');
    expect(open(source)).toEqual([]);
    expect(open(source.replace(SAME_REPO, 'true'))).toEqual(['safari']);
    expect(open(source.replace(SAME_REPO, `${SAME_REPO} || always()`))).toEqual(['safari']);
  });
});
