import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error - plain .mjs script, no type declarations
import { allWorkersTests } from '../../scripts/ci/workers-test-lane.mjs';
// @ts-expect-error - plain .mjs script, no type declarations
import { splitRuns, timingAlone } from '../../scripts/ci/workers-test-split.mjs';

const ROOT = join(__dirname, '../..');
const TIMING_FILES = [
  'workers-test/api-hang-concurrency.test.ts',
  'workers-test/cancelled-leader.test.ts',
  'workers-test/identity-cancelled-request.test.ts',
];

// cf:test runs the workerd tests as TWO vitest runs: all files in parallel except the timing files, then the timing files alone.
// A file in neither run would never be tested; a file in both would run (and be measured) under load again.
describe('cf:test runs every workers-test file in exactly one of its two runs', () => {
  it('every workers-test file is in exactly one run (the merge queue lane: no file arguments)', () => {
    const all: string[] = allWorkersTests();
    const { parallel, alone } = splitRuns(all, timingAlone());
    for (const f of all)
      expect(
        [...parallel, ...alone].filter(x => x === f),
        f
      ).toHaveLength(1);
    expect([...parallel, ...alone].sort()).toEqual([...all].sort());
    expect(parallel.filter((f: string) => alone.includes(f))).toEqual([]);
  });

  it('the same holds for the files a PR lane passes as arguments, and for one timing file asked alone', () => {
    const all: string[] = allWorkersTests();
    const lane = splitRuns(all, timingAlone());
    expect([...lane.parallel, ...lane.alone].sort()).toEqual([...all].sort());
    const one = splitRuns([TIMING_FILES[0]], timingAlone());
    expect(one).toEqual({ parallel: [], alone: [TIMING_FILES[0]] });
  });

  it('every timing file named in timing-alone.txt exists (a stale entry would run nothing alone)', () => {
    const named: string[] = timingAlone();
    expect(named.length).toBeGreaterThan(0);
    for (const f of named) expect(existsSync(join(ROOT, 'apps/api', f)), f).toBe(true);
    expect(new Set(named).size, 'a file listed twice').toBe(named.length);
  });

  it('the timing run holds the known clock-budget files', () => {
    const named: string[] = timingAlone();
    for (const f of TIMING_FILES) expect(named, f).toContain(f);
  });

  // A NEW clock budget must not slip into the parallel run unseen, where it would measure the neighbours.
  it('every file that asserts an upper bound on a time runs alone, or is named here with the reason', () => {
    const COARSE = new Map([
      [
        'workers-test/owner-new-order-mail.test.ts',
        'one 10 s bound that tells "answered before the held mail send" from "waited for it"',
      ],
    ]);
    const CLOCK_ASSERT =
      /expect\(\s*(?:Date\.now\(\)\s*-|ms\[|(?:\w+\.)?ms\b|\w*Ms\b|elapsed|took)[^;]*?\.toBeLessThan(?:OrEqual)?\(/;
    const measuring = (allWorkersTests() as string[]).filter(f =>
      CLOCK_ASSERT.test(readFileSync(join(ROOT, 'apps/api', f), 'utf8'))
    );
    const alone: string[] = timingAlone();
    expect(measuring.filter(f => !alone.includes(f) && !COARSE.has(f))).toEqual([]);
    // The pattern still sees the budgets it was written for, and no exception has gone stale.
    expect(measuring).toEqual(
      expect.arrayContaining([
        'workers-test/api-hang-concurrency.test.ts',
        'workers-test/cancelled-leader.test.ts',
        ...COARSE.keys(),
      ])
    );
  });

  it('cf:test calls the runner with the file arguments; ci.yml is untouched by the split', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'apps/api/package.json'), 'utf8'));
    expect(pkg.scripts['cf:test']).toContain('node ../../scripts/ci/run-workers-tests.mjs');
    expect(pkg.scripts['cf:test']).not.toMatch(/vitest run --config vitest\.workers\.config\.mts/);
    const runner = readFileSync(join(ROOT, 'scripts/ci/run-workers-tests.mjs'), 'utf8');
    expect(runner).toContain('--no-file-parallelism');
    expect(runner).toContain('splitRuns(files)');
  });
});

// The workers-test config answers OneSignal itself: no workers test reaches the real service (its 401 answers filled the CI log and
// took a real network round trip), and a test that needs a failed push still sees a refusal.
describe('the gateway stand-in answers OneSignal, and only OneSignal, itself', () => {
  const cfg = readFileSync(join(ROOT, 'apps/api/vitest.workers.config.mts'), 'utf8');
  it('onesignal.com answers 401 from the stand-in before the pass-through', () => {
    const at = cfg.indexOf('onesignal\\\\.com$/.test(u.hostname)');
    const pass = cfg.indexOf('if (!GATEWAYS.test(u.hostname)) return fetch(request);');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(pass);
    expect(cfg.slice(at, pass)).toContain('status: 401');
  });
  it('the pass-through itself is unchanged (one fetch(request), for hosts nothing else answers)', () => {
    expect(cfg.match(/return fetch\(request\)/g)).toHaveLength(1);
  });
});
