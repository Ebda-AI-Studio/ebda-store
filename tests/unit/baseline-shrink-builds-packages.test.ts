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

  it.each([
    'npm run db:generate',
    'npm run build -w packages/database',
    'npm run build -w packages/shared',
  ])('runs "%s" before the first vitest step', cmd => {
    const i = at(cmd);
    expect(i, `${cmd} is missing`).toBeGreaterThan(-1);
    expect(i, `${cmd} must come before the first vitest step`).toBeLessThan(firstVitest);
  });
});
