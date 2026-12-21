/**
 * Design note docs/design/startup-budget-relative-estimator.md: the PR-vs-main startup CPU comparison judges the MEDIAN of
 * N interleaved pairs, not the minimum of 5. Same thresholds (ratio 0.01, slackMs 2, 125 ms ceiling, byte ceilings).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  minSample,
  relativeEstimate,
  relativeProblems,
  samplesVerdict,
  verdict,
} from '../../scripts/ci/worker-startup-budget.mjs';
import budget from '../../scripts/ci/worker-startup-budget.json';

/** Samples recorded by CI (artifact worker-startup-budget), [PR samples, main samples], 5 interleaved pairs each. */
const RECORDED: Array<{ run: number; pr: number[]; base: number[] }> = [
  {
    run: 49848085475,
    pr: [214.4, 211.8, 214.2, 212.2, 209.1],
    base: [213.4, 213, 212.2, 208.9, 215.3],
  },
  {
    run: 49945278368,
    pr: [208.5, 209.6, 218.1, 218.4, 216.8],
    base: [221, 219.3, 205.8, 217.1, 213.1],
  },
  {
    run: 49946847409,
    pr: [200.4, 198.2, 194.1, 203.2, 212.6],
    base: [199.8, 193.7, 198.8, 211.3, 222.8],
  },
  {
    run: 49949071523,
    pr: [306.8, 304.4, 312.3, 300.6, 314.3],
    base: [301.6, 306.2, 302.2, 302.6, 340.8],
  },
  {
    run: 49949662403,
    pr: [337.3, 340.8, 344.6, 362.8, 364.2],
    base: [343.7, 345.3, 338.8, 356.1, 343.8],
  },
  {
    run: 49950423266,
    pr: [345.8, 344.8, 353.8, 344.1, 338.9],
    base: [335.9, 372.3, 351.8, 342.7, 339.2],
  },
  {
    run: 49950506062,
    pr: [210.2, 215.1, 214.1, 210.5, 214.7],
    base: [214.5, 213.6, 212.9, 215, 212.7],
  },
  {
    run: 49951181818,
    pr: [216.6, 220.4, 215.5, 219.4, 215.2],
    base: [216.6, 218.2, 219.3, 222, 216.8],
  },
  {
    run: 49953414436,
    pr: [363.8, 369.8, 349.3, 351, 352.4],
    base: [365.8, 355.1, 357, 343.4, 344],
  },
  {
    run: 49956585911,
    pr: [208.1, 224.2, 211.7, 210.7, 209.8],
    base: [211.7, 210.5, 233.5, 217, 217.8],
  },
  {
    run: 49956616020,
    pr: [308.1, 291.4, 302.5, 302, 303],
    base: [292.1, 299.9, 297.1, 299.7, 289.8],
  },
  {
    run: 49958113713,
    pr: [216.2, 207, 214.5, 206.6, 221.4],
    base: [215.8, 215.5, 208.3, 215.1, 201.9],
  },
];
const PR1526 = RECORDED[RECORDED.length - 1];

const minFails = (pr: number[], base: number[]) =>
  relativeProblems(minSample(pr), minSample(base), budget.relative).length > 0;
const medianFails = (pr: number[], base: number[]) =>
  relativeProblems(relativeEstimate(pr), relativeEstimate(base), budget.relative).length > 0;

describe('the thresholds the estimator change must not touch (Ruling STARTUP-HEADROOM-1216)', () => {
  it('ratio 0.01, slackMs 2 and the byte ceilings are unchanged; no absolute CPU ceiling (STARTUP-REAL-NUMBER-1221)', () => {
    expect(budget.relative).toEqual({ ratio: 0.01, slackMs: 2 });
    expect('startupCpuMs' in budget).toBe(false);
    expect(budget.bundleBytes).toBe(8_600_000);
    expect(budget.bundleGzipBytes).toBe(2_400_000);
  });
});

describe('relativeEstimate: the median of the real samples', () => {
  it('odd and even sets', () => {
    expect(relativeEstimate([3, 1, 2])).toBe(2);
    expect(relativeEstimate([4, 1, 2, 3])).toBe(2.5);
  });
  it('a profile that recorded nothing (0, negative, NaN) is not a sample; no real sample is 0 (not measured)', () => {
    expect(relativeEstimate([120, 0, 130, NaN, -1, 125])).toBe(125);
    expect(relativeEstimate([])).toBe(0);
    expect(relativeEstimate([0, 0])).toBe(0);
  });
});

describe('the recorded #1526 run (Worker dry-run (api) failed on a bundle main already had)', () => {
  it('the old rule (min of 5) fails it: PR 206.6 vs main 201.9 with an allowed 4 ms, while main alone spans 201.9 to 215.8', () => {
    expect(minSample(PR1526.pr)).toBe(206.6);
    expect(minSample(PR1526.base)).toBe(201.9);
    expect(minFails(PR1526.pr, PR1526.base)).toBe(true);
  });
  it('the median of the same samples passes it', () => {
    expect(medianFails(PR1526.pr, PR1526.base)).toBe(false);
  });
  it('the same samples with the PR 10 ms slower still fail', () => {
    expect(
      medianFails(
        PR1526.pr.map(x => x + 10),
        PR1526.base
      )
    ).toBe(true);
  });
});

describe('verdict judges the relative comparison on the estimator it is given', () => {
  const measured = { startupCpuMs: 100, bundleBytes: 7_000_000, bundleGzipBytes: 2_000_000 };
  const gate = { mode: 'relative', skipAbsoluteCpu: true, reason: 'relative-vs-baseline' };
  it('compares prMs with baselineMs (not the absolute min) when prMs is given', () => {
    expect(verdict({ measured, budget, gate, baselineMs: 100, prMs: 101 })).toEqual([]);
    expect(verdict({ measured, budget, gate, baselineMs: 100, prMs: 110 })).toHaveLength(1);
  });
  it('relative mode without a PR estimate throws: it never falls back to comparing the PR minimum with the baseline median', () => {
    expect(() => verdict({ measured, budget, gate, baselineMs: 100 })).toThrow(/prMs/);
  });
  it('the size ceilings stay blocking whatever the CPU says', () => {
    const big = { ...measured, bundleBytes: budget.bundleBytes + 1 };
    expect(verdict({ measured: big, budget, gate, baselineMs: 100, prMs: 100 })).toHaveLength(1);
  });
});

describe('samplesVerdict: the one place samples become a verdict (main() calls only this)', () => {
  const sizes = { bundleBytes: 7_000_000, bundleGzipBytes: 2_000_000 };
  const relGate = { mode: 'relative', skipAbsoluteCpu: true, reason: 'relative-vs-baseline' };
  const run = (samples: number[], baseSamples?: number[], gate = relGate) =>
    samplesVerdict({ samples, baseSamples, sizes, budget, gate });
  it('relative: the recorded #1526 samples pass, with the MEDIANS as the comparison inputs', () => {
    const r = run(PR1526.pr, PR1526.base);
    expect(r.problems).toEqual([]);
    expect(r.relativeComparison).toEqual({
      estimator: 'median',
      pairs: 5,
      prMs: relativeEstimate(PR1526.pr),
      baseMs: relativeEstimate(PR1526.base),
    });
    // the absolute-arm value stays the minimum
    expect(r.measured.startupCpuMs).toBe(206.6);
  });
  it('relative: the same samples with the PR 10 ms slower fail', () => {
    expect(
      run(
        PR1526.pr.map(x => x + 10),
        PR1526.base
      ).problems
    ).toHaveLength(1);
  });
  it('relative: a PR whose MINIMUM is fine but whose median is 10 ms over main fails (the minimum is not what is compared)', () => {
    const base = [100, 100, 100, 100, 100];
    const pr = [100, 112, 112, 112, 112];
    expect(minFails(pr, base)).toBe(false);
    expect(run(pr, base).problems).toHaveLength(1);
  });
  it('relative: a PR whose median is fine but whose minimum is over main fails nothing the minimum alone would have caught wrongly', () => {
    const base = [100, 100, 100, 100, 100];
    const pr = [90, 100, 100, 100, 100];
    expect(run(pr, base).problems).toEqual([]);
  });
  it('absolute arm (no baseline): with no ceiling in the budget (STARTUP-REAL-NUMBER-1221) CPU is not gated, a budget WITH one judges the minimum', () => {
    const abs = { mode: 'absolute', skipAbsoluteCpu: false, reason: 'no baseline requested' };
    expect(run([130, 126, 240, 250, 227], undefined, abs).problems).toEqual([]);
    expect(run([130, 126, 140, 150, 127], undefined, abs).relativeComparison).toBeUndefined();
    const withCeiling = { ...budget, startupCpuMs: 125 };
    const judged = (samples: number[]) =>
      samplesVerdict({ samples, sizes, budget: withCeiling, gate: abs }).problems;
    expect(judged([130, 124, 140, 150, 127])).toEqual([]);
    expect(judged([130, 126, 140, 150, 127])).toHaveLength(1);
  });
});

// ---- simulation: seeded bootstrap of the recorded samples ----------------------------------------------------------
// Every recorded run is normalised by its own median (so runners of 200 and 350 ms pool), then PR and main samples are drawn
// from that pool. The null case (no change) measures the false-failure rate; a shift on the PR side measures detection.
// Assumes i.i.d. samples (the recorded PR/main pair correlation is -0.03 on average, so interleaving did not pair them).
const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const POOL = RECORDED.flatMap(r => {
  const all = [...r.pr, ...r.base];
  const m = med(all);
  return all.map(x => x / m);
});
function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function failRate(
  scale: number,
  shift: number,
  pairs: number,
  fails: (p: number[], b: number[]) => boolean
) {
  const r = rng(1000 + Math.round(shift * 10) + pairs);
  const draw = () => POOL[Math.floor(r() * POOL.length)] * scale;
  const N = 20_000;
  let f = 0;
  for (let i = 0; i < N; i++) {
    const pr: number[] = [];
    const base: number[] = [];
    for (let k = 0; k < pairs; k++) {
      pr.push(draw() + shift);
      base.push(draw());
    }
    if (fails(pr, base)) f++;
  }
  return f / N;
}

describe('simulation on the recorded samples (design note docs/design/startup-budget-relative-estimator.md)', () => {
  it('the old rule (min of 5) falsely fails a PR that changed nothing about 1 run in 5 (CI: 4 of 14 runs)', () => {
    expect(failRate(210, 0, 5, minFails)).toBeGreaterThan(0.15);
    expect(failRate(350, 0, 5, minFails)).toBeGreaterThan(0.15);
  });
  it('the new rule (median of 15 pairs) falsely fails under 3 percent', () => {
    expect(failRate(210, 0, 15, medianFails)).toBeLessThan(0.03);
    expect(failRate(350, 0, 15, medianFails)).toBeLessThan(0.03);
  });
  it('a real +10 ms regression still fails: 99 percent at a 210 ms runner, 95 percent at 350 ms (old rule: 90 / 73)', () => {
    expect(failRate(210, 10, 15, medianFails)).toBeGreaterThan(0.99);
    expect(failRate(350, 10, 15, medianFails)).toBeGreaterThan(0.95);
  });
  it('a regression is never easier to hide than before: at +10 ms the new rule detects at least as often as the old one', () => {
    expect(failRate(210, 10, 15, medianFails)).toBeGreaterThanOrEqual(
      failRate(210, 10, 5, minFails)
    );
    expect(failRate(350, 10, 15, medianFails)).toBeGreaterThanOrEqual(
      failRate(350, 10, 5, minFails)
    );
  });
});

describe('the CI step runs the API comparison with 15 pairs', () => {
  const ci = readFileSync(path.join(__dirname, '../../.github/workflows/ci.yml'), 'utf8');
  it('pull requests profile 15 interleaved pairs against main; the absolute (main, nightly) arm keeps 5 runs', () => {
    expect(ci).toMatch(
      /node scripts\/ci\/worker-startup-budget\.mjs --runs 15 --baseline-ref origin\/main --record "\$RUNNER_TEMP\/worker-startup-budget\.json"/
    );
    expect(ci).toMatch(
      /node scripts\/ci\/worker-startup-budget\.mjs --runs 5 --record "\$RUNNER_TEMP\/worker-startup-budget\.json"/
    );
  });
});
