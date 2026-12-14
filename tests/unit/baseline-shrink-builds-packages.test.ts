/**
 * The nightly "Baseline shrink" job failed every night from 2026-12-01 ("Failed to resolve entry for package @ebda/database"): its vitest steps
 * import apps/api, which needs the BUILT database and shared packages, and the job never built them. Pins the order: generate + build both
 * packages BEFORE the first step that runs vitest.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const wf = parse(
  fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/baseline-shrink.yml'), 'utf8')
);
const runs: string[] = wf.jobs.shrink.steps.map((s: { run?: string }) => String(s.run ?? ''));

describe('baseline-shrink workflow', () => {
  const at = (needle: string) => runs.findIndex(r => r.includes(needle));
  const firstVitest = runs.findIndex(r => /\bvitest\b/.test(r));

  it('has steps that run vitest (guards against an empty pass)', () => {
    expect(firstVitest).toBeGreaterThan(-1);
  });

  it('the step that pushes does not hand the strict setting to the pre-push hook; every other step keeps it', () => {
    const pushes = wf.jobs.shrink.steps.filter((s: { run?: string }) =>
      /\bgit push\b/.test(String(s.run ?? ''))
    );
    expect(pushes).toHaveLength(1);
    expect({ ...wf.env, ...pushes[0].env }.RATCHET_STRICT_STALE).not.toBe('1');
    expect(wf.env.RATCHET_STRICT_STALE).toBe('1');
    expect(runs.join('\n')).not.toMatch(/HUSKY=0|--no-verify/);
  });

  it.each([
    'npm run db:generate',
    'npm run build -w packages/database',
    'npm run build -w packages/shared',
  ])('runs "%s" before the first vitest step', cmd => {
    const i = at(cmd);
    expect(i, `${cmd} is missing`).toBeGreaterThan(-1);
    expect(i, `${cmd} must come before the first vitest step`).toBeLessThan(firstVitest);
  });

  // The push runs husky's pre-push scanner tests. With the job's RATCHET_STRICT_STALE=1 inherited there, a stale entry in a
  // hand-edited allowlist (report-only in this job) failed the push every night.
  it('pushes with strict-stale off, so the pre-push hook cannot fail on a stale entry', () => {
    const pushes = runs.flatMap(r => r.split('\n')).filter(l => /^\s*[^#]*\bgit push\b/.test(l));
    expect(pushes.length).toBeGreaterThan(0);
    for (const line of pushes) expect(line).toMatch(/\bRATCHET_STRICT_STALE=0 git push\b/);
  });
});
