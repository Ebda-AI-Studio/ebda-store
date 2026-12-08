/**
 * Code of a fork may not reach our own machine. A job that runs on `pull_request` names no label of ours, also not as the fallback for a missing
 * runner variable (Ruling PR-FALLBACK-HOSTED-1), or it carries the condition below. The VALUE of the variable is a setting: no test sees it.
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

/** Open jobs per workflow, may only go down (35 when this guard came). The last file is being changed in PR #1390. */
const KNOWN: Record<string, number> = { 'first-shop-journey.yml': 1 };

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
  it('the guard sees a job of ci.yml that gets the Mac fallback back', () => {
    const source = readFileSync(path.join(DIR, 'ci.yml'), 'utf8');
    expect(open(source)).toEqual([]);
    for (const mac of ['["self-hosted","ebda-mac"]', '["ebda-mac-light"]'])
      expect(open(source.replace('["ubuntu-24.04"]', mac)), mac).toHaveLength(1);
  });
  it('with a Mac label only the condition closes a job, and an `||` beside it opens it again', () => {
    const source = readFileSync(path.join(DIR, 'safari.yml'), 'utf8').replace(
      '["ubuntu-24.04"]',
      '["self-hosted","ebda-mac"]'
    );
    expect(open(source)).toEqual([]);
    expect(open(source.replace(SAME_REPO, 'true'))).toEqual(['safari']);
    expect(open(source.replace(SAME_REPO, `${SAME_REPO} || always()`))).toEqual(['safari']);
  });
});
