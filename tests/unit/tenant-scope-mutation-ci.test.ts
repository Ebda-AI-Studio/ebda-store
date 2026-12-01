/**
 * Decision 10 / D09-033: the tenant-scope mutation proof is wired into CI and still points at real code.
 * The proof itself (remove the scope, the two-store tests go red) runs on workerd in the `workerd-integration` job via
 * scripts/ci/tenant-scope-mutation.mjs; this static file keeps it from rotting between those runs.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MUTATIONS,
  TESTS,
  applyMutation,
  failedCount,
} from '../../scripts/ci/tenant-scope-mutation.mjs';

const ROOT = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

describe('tenant scope mutation proof', () => {
  it.each(MUTATIONS.map(m => [m.id, m] as const))(
    'anchor of %s occurs exactly once and changes the source',
    (_id, m) => {
      const src = read(m.file);
      expect(src.split(m.find).length - 1).toBe(1);
      expect(applyMutation(src, m)).not.toBe(src);
    }
  );

  it('a moved anchor fails loudly instead of silently dropping the proof', () => {
    expect(() => applyMutation('nothing here', MUTATIONS[0])).toThrow(/found 0 times/);
  });

  it('reads the failing-test count from every vitest summary shape (CI printed `1 failed | 1 passed` and the proof read it as a crash)', () => {
    expect(
      failedCount(' Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 1 passed (2)\n')
    ).toBe('1');
    expect(failedCount('      Tests  3 failed (3)')).toBe('3');
    expect(
      failedCount(
        '\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[31m2 failed\u001b[39m\u001b[22m | 5 passed (7)'
      )
    ).toBe('2');
    expect(failedCount('      Tests  7 passed (7)')).toBeUndefined();
    expect(failedCount('Error: crashed before any test ran')).toBeUndefined();
  });

  it('covers both scope layers and the unresolved-id rule', () => {
    const ids = MUTATIONS.map(m => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'do-bind-foreign-store',
        'do-bind-unresolved-id',
        'write-engine-create-store-scope',
        'write-engine-update-store-scope',
      ])
    );
  });

  it('the two-store test files exist and the CI job runs the mutation script after the workerd suite', () => {
    for (const t of TESTS) expect(read(`apps/api/${t}`)).toMatch(/describe\(/);
    const ci = read('.github/workflows/ci.yml');
    const job = ci.slice(ci.indexOf('  workerd-integration:'));
    const suite = job.indexOf('npm run cf:test:do -w apps/api');
    const mutation = job.indexOf('node scripts/ci/tenant-scope-mutation.mjs');
    expect(suite).toBeGreaterThan(0);
    expect(mutation).toBeGreaterThan(suite);
    expect(mutation).toBeLessThan(job.indexOf('Release the heavy-job host lock'));
  });
});
