import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  activeMs,
  bannedInputProblems,
  budgetProblems,
  bundleGrowthLine,
  cpuGate,
  headroomNotice,
  HEADROOM_WARN_SHARE,
  partitionCpuProblems,
  median,
  minSample,
  nearCeilingWarnings,
  printGzipContributors,
  relativeProblems,
  standInImporterProblems,
  verdict,
} from '../../scripts/ci/worker-startup-budget.mjs';
import budget from '../../scripts/ci/worker-startup-budget.json';
import webBudget from '../../scripts/ci/worker-startup-budget-web.json';
import adminBudget from '../../scripts/ci/worker-startup-budget-admin.json';

const ok = { startupCpuMs: 90, bundleBytes: 7_518_999, bundleGzipBytes: 2_171_018 };

describe('API Worker startup budget verdict', () => {
  it('the recorded post-fix baseline passes', () => {
    expect(budgetProblems(ok, budget)).toEqual([]);
  });
  it("STARTUP-REAL-NUMBER-1221: the API has no absolute CPU ceiling (a local number is not Cloudflare's); the web budget still has one", () => {
    expect(budgetProblems({ ...ok, startupCpuMs: 164 }, budget)).toEqual([]);
    expect(
      budgetProblems({ ...ok, startupCpuMs: webBudget.startupCpuMs + 1 }, webBudget)
    ).toHaveLength(1);
  });
  it('each metric fails on its own', () => {
    expect(budgetProblems({ ...ok, bundleBytes: budget.bundleBytes + 1 }, budget)).toHaveLength(1);
    expect(
      budgetProblems({ ...ok, bundleGzipBytes: budget.bundleGzipBytes + 1 }, budget)
    ).toHaveLength(1);
  });
  it('a missing measurement (NaN) never passes where a ceiling exists', () => {
    expect(budgetProblems({ ...ok, startupCpuMs: NaN }, webBudget)).toHaveLength(1);
  });
  it('skipCpu leaves bundle gates in force but not the absolute CPU ceiling', () => {
    expect(budgetProblems({ ...ok, startupCpuMs: 189 }, budget, { skipCpu: true })).toEqual([]);
    expect(
      budgetProblems({ ...ok, bundleBytes: budget.bundleBytes + 1 }, budget, { skipCpu: true })
    ).toHaveLength(1);
  });
  it('relative: a loaded runner that slows both bundles equally passes', () => {
    // STARTUP-HEADROOM-1216: the measure is the minimum of several runs of BOTH bundles in the same job, so a slowed runner moves both together
    expect(relativeProblems(181, 180, budget.relative)).toEqual([]);
  });
  it('relative (STARTUP-HEADROOM-1216): a PR may add about 3 ms over main, not 5', () => {
    expect(relativeProblems(120.5, 118, budget.relative)).toEqual([]); // +2.5 ms
    expect(relativeProblems(123.5, 118, budget.relative)).toHaveLength(1); // +5.5 ms
  });
  it('relative: a 100 ms top-level loop on a 90 ms base fails', () => {
    expect(relativeProblems(190, 90, budget.relative)).toHaveLength(1);
  });
  it('relative: an unmeasured side never passes', () => {
    expect(relativeProblems(NaN, 90, budget.relative)).toHaveLength(1);
    expect(relativeProblems(90, 0, budget.relative)).toHaveLength(1);
  });
  it('activeMs sums every sample except (idle)', () => {
    const profile = {
      nodes: [
        { id: 1, callFrame: { functionName: '(idle)' } },
        { id: 2, callFrame: { functionName: 'x' } },
      ],
      samples: [1, 2, 2, 1],
      timeDeltas: [5000, 1000, 2000, 7000],
    };
    expect(activeMs(profile)).toBe(3);
  });
  it('median of odd and even sets', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe('minSample: a profile that recorded nothing is not the fastest start', () => {
  it('ignores 0, negative and NaN samples (the #260 baseline: 127.8, 128.6, 0, 147.2, 124.9)', () => {
    expect(minSample([127.8, 128.6, 0, 147.2, 124.9])).toBe(124.9);
    expect(minSample([130, -1, NaN, 126.5])).toBe(126.5);
  });
  it('is 0 (not measured) only when no sample is real, and that still fails the relative verdict', () => {
    expect(minSample([])).toBe(0);
    expect(minSample([0, 0])).toBe(0);
    expect(relativeProblems(101, minSample([0, 0]), { ratio: 0.2, slackMs: 20 })).toHaveLength(1);
  });
  it('with the zero dropped, the PR from that run passes against its base', () => {
    const base = minSample([127.8, 128.6, 0, 147.2, 124.9]);
    const pr = minSample([109.7, 101.1, 112.5, 138.4, 104.2]);
    expect(relativeProblems(pr, base, { ratio: 0.2, slackMs: 20 })).toEqual([]);
  });
});

describe('stand-ins have only their checked importers (plan 2026-12-17-api-bundle-headroom)', () => {
  const importing = (importer: string, stub: string) => ({
    inputs: { [importer]: { imports: [{ path: stub, kind: 'require-call' }] } },
  });
  const JWT = '../../node_modules/jsonwebtoken/lib/psSupported.js';
  const SDK = '../../node_modules/@modelcontextprotocol/sdk/dist/esm/validation/ajv-provider.js';
  it('the three jsonwebtoken files may import the semver stand-in, the SDK provider the ajv ones', () => {
    expect(standInImporterProblems(importing(JWT, 'src/cf/stubs/semver.ts'))).toEqual([]);
    expect(standInImporterProblems(importing(SDK, 'src/cf/stubs/ajv.ts'))).toEqual([]);
    expect(standInImporterProblems(importing(SDK, 'src/cf/stubs/ajv-formats.ts'))).toEqual([]);
    expect(standInImporterProblems({ inputs: {} })).toEqual([]);
  });
  it('any other importer is named', () => {
    const semver = standInImporterProblems(
      importing('../../node_modules/some-new-dep/index.js', 'src/cf/stubs/semver.ts')
    );
    expect(semver).toHaveLength(1);
    expect(semver[0]).toMatch(/some-new-dep/);
    const ajv = standInImporterProblems(
      importing('src/mcp/own-validator.ts', 'src/cf/stubs/ajv.ts')
    );
    expect(ajv).toHaveLength(1);
    expect(ajv[0]).toMatch(/own-validator/);
    // the SDK may not use the semver one, nor jsonwebtoken the ajv one
    expect(standInImporterProblems(importing(SDK, 'src/cf/stubs/semver.ts'))).toHaveLength(1);
    expect(standInImporterProblems(importing(JWT, 'src/cf/stubs/ajv.ts'))).toHaveLength(1);
  });
});

describe('banned bundle inputs (Ruling BUNDLE-BUDGET-9)', () => {
  const meta = (inputs: string[]) => ({
    outputs: {
      'out/worker.js': { inputs: Object.fromEntries(inputs.map(f => [f, { bytesInOutput: 1 }])) },
      'out/worker.js.map': { inputs: {} },
    },
  });
  it('the English locale and the locales index are allowed', () => {
    expect(
      bannedInputProblems(
        meta([
          '../../node_modules/zod/v4/locales/en.js',
          '../../node_modules/zod/v4/locales/index.js',
        ])
      )
    ).toEqual([]);
  });
  it('any other zod locale fails, once per class', () => {
    const problems = bannedInputProblems(
      meta(['../../node_modules/zod/v4/locales/he.js', '../../node_modules/zod/v4/locales/ru.js'])
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^2 banned bundle input/);
  });
  it('the barcode shape masks may not re-enter worker.js (design note docs/design/api-bundle-barcode-masks-lazy-module.md)', () => {
    const problems = bannedInputProblems(meta(['src/cf/modules/barcode-shape-masks.mjs']));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/barcode shape masks/);
  });
  it('the barcode shape outlines module may not enter worker.js (row 3841)', () => {
    const problems = bannedInputProblems(meta(['src/cf/modules/barcode-shapes.mjs']));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/barcode shape outlines/);
  });
  it('the MCP server SDK may not re-enter worker.js, as the package or as the generated module', () => {
    for (const f of [
      '../../node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js',
      'src/cf/modules/mcp-sdk.mjs',
    ]) {
      const problems = bannedInputProblems(meta([f]));
      expect(problems, f).toHaveLength(1);
      expect(problems[0]).toMatch(/MCP server SDK/);
    }
  });
  it('the S3 SDK may not re-enter worker.js, as the packages or as the generated module', () => {
    for (const f of [
      '../../node_modules/@aws-sdk/client-s3/dist-es/S3Client.js',
      '../../node_modules/@smithy/core/dist-es/index.js',
      'src/cf/modules/aws-s3.mjs',
    ]) {
      const problems = bannedInputProblems(meta([f]));
      expect(problems, f).toHaveLength(1);
      expect(problems[0]).toMatch(/S3 SDK/);
    }
  });
  it('the invoice font may not enter worker.js', () => {
    const problems = bannedInputProblems(meta(['src/cf/modules/invoice-font.mjs']));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/invoice font/);
  });
  it('the model metadata may not re-enter worker.js, as the generated module or as the JSON (design note docs/design/api-bundle-prisma-meta-lazy-module.md)', () => {
    for (const f of [
      'src/cf/modules/prisma-meta.mjs',
      '../../packages/cf-schema/generated/prisma-meta.json',
    ]) {
      const problems = bannedInputProblems(meta([f]));
      expect(problems, f).toHaveLength(1);
      expect(problems[0]).toMatch(/model metadata/);
    }
  });
  it('a metafile without worker.js never passes', () => {
    expect(bannedInputProblems({ outputs: {} })).toHaveLength(1);
  });
});

describe('storefront (web) Worker budget, Ruling WEB-COLD-3', () => {
  // The CI reading on main after the Worker was minified (#1360; d88b1fc17, job 147444120533): the ceilings are set from it.
  const after = { startupCpuMs: 42.8, bundleBytes: 10_737_258, bundleGzipBytes: 2_801_333 };
  it('the bundle from before the minify switch fails both size gates, so losing the switch is noticed', () => {
    expect(
      budgetProblems(
        { startupCpuMs: 38.6, bundleBytes: 15_689_402, bundleGzipBytes: 3_225_399 },
        webBudget
      )
    ).toHaveLength(2);
  });
  it('the slimmed bundle passes', () => {
    expect(budgetProblems(after, webBudget)).toEqual([]);
  });
  it('the ceilings are at most 10 percent above the recorded reading (Ruling WEB-BUDGET-HEADROOM-1)', () => {
    expect(webBudget.bundleBytes).toBeLessThanOrEqual(after.bundleBytes * 1.1);
    expect(webBudget.bundleGzipBytes).toBeLessThanOrEqual(after.bundleGzipBytes * 1.1);
  });
  it('nobody changes a ceiling without a ruling: the ruling the budget names first states the same limits and reading', () => {
    const id = /^Ruling ([A-Z0-9-]+)/.exec(webBudget._ruling)?.[1];
    const ruling = readFileSync(path.join(__dirname, `../../docs/rulings/${id}.md`), 'utf8');
    const n = (v: number) => v.toLocaleString('en-US');
    expect(ruling).toContain(
      `Limits: ${n(webBudget.bundleBytes)} B raw, ${n(webBudget.bundleGzipBytes)} B gzip, ${webBudget.startupCpuMs} ms startup CPU.`
    );
    expect(ruling).toContain(
      `Reading: ${n(after.bundleBytes)} B raw, ${n(after.bundleGzipBytes)} B gzip`
    );
  });
  it('the old bundle (22.8 MB raw, 4.7 MB gzip, @sentry/nextjs in the server graph) fails both size gates', () => {
    expect(
      budgetProblems(
        { startupCpuMs: 38, bundleBytes: 22_813_353, bundleGzipBytes: 4_715_303 },
        webBudget
      )
    ).toHaveLength(2);
  });
});

describe('admin Worker startup budget (Ruling ADMIN-STARTUP-BUDGET-1)', () => {
  const measured = adminBudget.baseline.after;
  it('the first measurement (20.7 ms, 19.70 MB raw, 3.55 MB gzip) passes with headroom, not exactly at the ceiling', () => {
    expect(budgetProblems(measured, adminBudget)).toEqual([]);
    expect(adminBudget.startupCpuMs).toBeGreaterThan(measured.startupCpuMs * 2);
    expect(adminBudget.bundleBytes).toBeGreaterThan(measured.bundleBytes);
    expect(adminBudget.bundleBytes).toBeLessThan(measured.bundleBytes * 1.2);
  });
  it('a bundle one byte over, a gzip one byte over, or a startup over the ceiling each fail', () => {
    expect(
      budgetProblems({ ...measured, bundleBytes: adminBudget.bundleBytes + 1 }, adminBudget)
    ).toHaveLength(1);
    expect(
      budgetProblems({ ...measured, bundleGzipBytes: adminBudget.bundleGzipBytes + 1 }, adminBudget)
    ).toHaveLength(1);
    expect(
      budgetProblems({ ...measured, startupCpuMs: adminBudget.startupCpuMs + 1 }, adminBudget)
    ).toHaveLength(1);
  });
  it('relative mode keeps the shared ratio and slack', () => {
    expect(adminBudget.relative).toEqual({ ratio: 0.25, slackMs: 15 });
    expect(relativeProblems(60, 20.7, adminBudget.relative)).toHaveLength(1);
    expect(relativeProblems(30, 20.7, adminBudget.relative)).toEqual([]);
  });
});

describe('the startup CPU gate can never be silently off (Ruling WORKER-CPU-GATE-1, 2026-12-01)', () => {
  // The web PR baseline never built (Turbopack refused the symlinked node_modules), the old code then set skipCpu with no
  // relative check either, so neither the absolute ceiling nor the comparison ran and the job stayed green.
  const m = (startupCpuMs: number) => ({
    startupCpuMs,
    bundleBytes: webBudget.bundleBytes,
    bundleGzipBytes: webBudget.bundleGzipBytes,
  });
  const noBaseline = cpuGate({ baselineRequested: true, baseBuilt: false });

  it('a requested baseline that could not be built enforces the ABSOLUTE ceiling', () => {
    expect(noBaseline.skipAbsoluteCpu).toBe(false);
    expect(noBaseline.mode).toBe('absolute-baseline-unavailable');
    const problems = verdict({
      measured: m(webBudget.startupCpuMs + 1),
      budget: webBudget,
      gate: noBaseline,
    });
    expect(problems.join('\n')).toMatch(/startup CPU .* over the budget of 90 ms/);
    expect(verdict({ measured: m(60), budget: webBudget, gate: noBaseline })).toEqual([]);
  });
  it('a built baseline replaces the absolute ceiling with the relative comparison, which then runs', () => {
    const gate = cpuGate({ baselineRequested: true, baseBuilt: true });
    expect(gate.skipAbsoluteCpu).toBe(true);
    expect(gate.reason).toBeTruthy();
    expect(
      verdict({ measured: m(120), budget: webBudget, gate, baselineMs: 100, prMs: 120 })
    ).toEqual([]);
    expect(
      verdict({ measured: m(200), budget: webBudget, gate, baselineMs: 100, prMs: 200 })
    ).toHaveLength(1);
  });
  it('a baseline that could not be built is red for an app with no absolute ceiling (the API), never a warning only', () => {
    const problems = verdict({
      measured: { startupCpuMs: 60, bundleBytes: 1, bundleGzipBytes: 1 },
      budget,
      gate: noBaseline,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/startup CPU was NOT checked/);
    // main and the nightly ask for no baseline: Cloudflare's own number is read after the deploy
    expect(
      verdict({
        measured: { startupCpuMs: 60, bundleBytes: 1, bundleGzipBytes: 1 },
        budget,
        gate: cpuGate({}),
      })
    ).toEqual([]);
  });
  it('no baseline requested (main, nightly) is the absolute ceiling', () => {
    const gate = cpuGate({});
    expect(gate.skipAbsoluteCpu).toBe(false);
    expect(verdict({ measured: m(91), budget: webBudget, gate })).toHaveLength(1);
  });
  it('skipping the absolute CPU check without a named reason and a baseline measurement throws, never passes', () => {
    const base = { measured: m(500), budget: webBudget };
    expect(() =>
      verdict({
        ...base,
        gate: { mode: 'relative', skipAbsoluteCpu: true, reason: '' },
        baselineMs: 50,
      })
    ).toThrow(/refusing/);
    expect(() =>
      verdict({ ...base, gate: { mode: 'relative', skipAbsoluteCpu: true, reason: 'r' } })
    ).toThrow(/refusing/);
    expect(() =>
      verdict({
        ...base,
        gate: { mode: 'absolute-baseline-unavailable', skipAbsoluteCpu: true, reason: 'r' },
        baselineMs: 50,
      })
    ).toThrow(/refusing/);
  });
  it('no cpuGate outcome has the absolute check off without the relative check on', () => {
    for (const baselineRequested of [true, false])
      for (const baseBuilt of [true, false]) {
        const g = cpuGate({ baselineRequested, baseBuilt });
        if (g.skipAbsoluteCpu) expect(g.mode).toBe('relative');
        expect(g.reason).toBeTruthy();
      }
  });
  it('the baseline worktree gets real copies of node_modules, not symlinks (Turbopack root)', () => {
    const src = readFileSync(
      path.join(__dirname, '../../scripts/ci/worker-startup-budget.mjs'),
      'utf8'
    );
    expect(src).not.toMatch(/symlinkSync/);
    expect(src).toMatch(/'cp', \['-a', '-l'/);
  });
});

describe('MQ-WEB-DRYRUN-1: admin startup CPU on a push to main is report-only (M02)', () => {
  const adminBudget = {
    startupCpuMs: 90,
    bundleBytes: 1000,
    bundleGzipBytes: 500,
    relative: { ratio: 0.25, slackMs: 15 },
  };
  const absolute = cpuGate({});
  it('a CPU overrun is reported, not blocking, with the flag; a size overrun still blocks', () => {
    const cpuOver = verdict({
      measured: { startupCpuMs: 300, bundleBytes: 900, bundleGzipBytes: 400 },
      budget: adminBudget,
      gate: absolute,
    });
    expect(cpuOver.length).toBeGreaterThan(0);
    expect(partitionCpuProblems(cpuOver, true)).toEqual({ blocking: [], reported: cpuOver });
    const both = verdict({
      measured: { startupCpuMs: 300, bundleBytes: 2000, bundleGzipBytes: 400 },
      budget: adminBudget,
      gate: absolute,
    });
    const p = partitionCpuProblems(both, true);
    expect(p.reported).toHaveLength(1);
    expect(p.blocking).toHaveLength(1);
    expect(p.blocking[0]).toMatch(/bundle size/);
  });
  it('without the flag every problem blocks (pull request and merge group keep the CPU gate)', () => {
    const cpuOver = verdict({
      measured: { startupCpuMs: 300, bundleBytes: 900, bundleGzipBytes: 400 },
      budget: adminBudget,
      gate: absolute,
    });
    expect(partitionCpuProblems(cpuOver, false)).toEqual({ blocking: cpuOver, reported: [] });
  });
  it('ci.yml: only the admin push/nightly arm passes --cpu-report-only; web and the PR / merge-group arms stay blocking', () => {
    const ci = readFileSync(path.resolve(__dirname, '../../.github/workflows/ci.yml'), 'utf8');
    expect(ci.match(/--cpu-report-only/g)).toHaveLength(1);
    expect(ci).toMatch(/--app admin --runs 5 --cpu-report-only --record/);
    expect(ci).not.toMatch(/--app (web|api) [^\n]*--cpu-report-only/);
    expect(ci).toMatch(/--app admin --runs 5 --baseline-ref "\$base" --record/);
  });
});

describe('headroom notice: warn from 95% of the gzipped budget, never fail', () => {
  const B = 3_900_000;
  const at = (share: number) => Math.round(B * share);
  it('prints size, share and headroom on every run', () => {
    const n = headroomNotice('admin', 3_551_285, B);
    expect(n.line).toBe('admin gzipped bundle 3551285 B of 3900000 B (91.1%): headroom 348715 B');
    expect(n.warn).toBe(false);
  });
  it('the threshold is 95% and is inclusive: 94.99% is quiet, exactly 95% warns', () => {
    expect(HEADROOM_WARN_SHARE).toBe(0.95);
    expect(headroomNotice('admin', 3_704_999, B).warn).toBe(false);
    expect(headroomNotice('admin', 3_705_000, B).warn).toBe(true);
    expect(headroomNotice('admin', at(0.999), B).warn).toBe(true);
  });
  it('at the budget it still warns with zero headroom; over it does not warn (the blocking check owns that message)', () => {
    const exact = headroomNotice('admin', B, B);
    expect(exact.warn).toBe(true);
    expect(exact.headroom).toBe(0);
    const over = headroomNotice('admin', B + 1, B);
    expect(over.warn).toBe(false);
    expect(over.headroom).toBe(-1);
    expect(budgetProblems({ ...ok, bundleGzipBytes: B + 1 }, { ...adminBudget }).join()).toMatch(
      /gzipped bundle size/
    );
  });
});

describe('what a change adds to the bundle is printed', () => {
  it('says the difference from the base built in the same job, with its sign', () => {
    expect(bundleGrowthLine('api', 2_370_000, 2_360_000, 'origin/main')).toBe(
      'api gzipped bundle vs origin/main: +10000 B (origin/main 2360000 B)'
    );
    expect(bundleGrowthLine('api', 2_359_000, 2_360_000, 'origin/main')).toContain(': -1000 B');
  });
});

describe('QUEUE-RED-ROOTS: size reports (OPTIMIZE-1221)', () => {
  const b = { bundleBytes: 1000, bundleGzipBytes: 400 };
  it('warns from 95% of a ceiling, never below, and says nothing over it (that is the blocking problem)', () => {
    expect(nearCeilingWarnings({ bundleBytes: 940, bundleGzipBytes: 379 }, b)).toEqual([]);
    const w = nearCeilingWarnings({ bundleBytes: 500, bundleGzipBytes: 381 }, b);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('gzipped bundle size is at 95.3%');
    expect(nearCeilingWarnings({ bundleBytes: 1001, bundleGzipBytes: 401 }, b)).toEqual([]);
  });
  it('the admin ceiling stays the one Ahmad set (never raised to make a red go away)', () => {
    expect(adminBudget.bundleGzipBytes).toBe(3_900_000);
  });
  it('ranks packages and files by their real gzip size and skips the static assets', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gz-contrib-'));
    try {
      const put = (rel: string, body: string) => {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        writeFileSync(path.join(dir, rel), body);
      };
      const noise = Array.from({ length: 4000 }, (_, i) => `v${i}=${(i * 7919) % 10007};`).join('');
      put('server-functions/default/node_modules/big-lib/index.js', noise);
      put('server-functions/default/node_modules/small-lib/index.js', 'x=1;');
      put('server-functions/default/handler.mjs', 'export {}');
      put('assets/huge.js', noise.repeat(4));
      const lines: string[] = [];
      const r = printGzipContributors(dir, 30, (l: string) => lines.push(l));
      expect(r.found).toBe(true);
      expect(r.pkgs[0][0]).toBe('big-lib');
      expect(JSON.stringify(r.files)).not.toContain('assets');
      expect(lines.join('\n')).toContain('gzip contributors by package');
      expect(printGzipContributors(path.join(dir, 'nope'), 30, () => {}).found).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
