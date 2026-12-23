#!/usr/bin/env node
/**
 * API Worker startup budget. Cloudflare refuses a deploy whose global scope runs too long
 * (error 10021, "Script startup exceeded CPU time limit"): it hit the API Worker once after the
 * B2B merge and a plain re-dispatch got through, i.e. the Worker sits near the limit. This builds
 * the Worker the way `wrangler deploy` does (`--dry-run --outdir`), loads it in a local workerd
 * with the CPU profiler attached (100 us sampling) and fails when the measured startup CPU or the
 * bundle size crosses scripts/ci/worker-startup-budget.json.
 *
 * Why not `wrangler check startup`: it imports the bundle with NO vars bound, so config/index.ts
 * throws on JWT_SECRET (NODE_ENV=production) a few ms in and the profile never reaches the app
 * (measured 35 ms there vs 90 ms of real startup), and its 1.5 ms sampling is too coarse.
 *
 *   node scripts/ci/worker-startup-budget.mjs [--runs 5] [--config wrangler.jsonc] [--record out.json]
 *                                              [--baseline-ref origin/main] [--cpu-report-only]
 *
 * Two modes. ABSOLUTE (default, nightly/main on a quiet runner): startup CPU must stay under the
 * ceiling in the JSON, when it has one (the API has none since STARTUP-REAL-NUMBER-1221: its real number is read from
 * Cloudflare after every deploy, scripts/ci/startup-time-gate.mjs). RELATIVE (`--baseline-ref`, pull requests): the base ref is built and
 * profiled in the SAME job on the SAME runner, samples alternate PR/base, and the PR fails only
 * when the MEDIAN of its samples is slower than the base's median by more than `relative.ratio` plus `relative.slackMs`
 * (relativeEstimate; CI takes 15 pairs; docs/design/startup-budget-relative-estimator.md). A loaded
 * shared runner slows both bundles alike, so the absolute ceiling (which flaked at 189 ms vs 140 ms
 * on a starved runner, 2026-10-25) is replaced by the comparison on PRs, but ONLY while a baseline was actually built and
 * profiled (see cpuGate); if it cannot be built the absolute ceiling is enforced and the full error is annotated. Bundle size is deterministic and stays an
 * absolute gate in both modes.
 *
 * No database and no Cloudflare login. The numbers are local-workerd CPU, not Cloudflare's: the
 * budget is a regression gate with headroom, not the platform limit.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { utf8EscapeProblems } from './assert-utf8-bundle.mjs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// `--app api|web|admin` (default api). admin = the OpenNext merchant-admin Worker (bundle health-worker-entry.js, budget worker-startup-budget-admin.json); web = the OpenNext storefront Worker: its bundle is cache-worker-entry.js, its budget lives in
// worker-startup-budget-web.json, and the baseline is built with the deploy's own setup + build scripts.
const APP_NAME = (() => {
  const i = process.argv.indexOf('--app');
  return i > 0 ? process.argv[i + 1] : 'api';
})();
const API = path.join(ROOT, 'apps', APP_NAME);
// the generated entries the deploys use: web = cache-worker-entry.js, admin = health-worker-entry.js (apps/admin/health-worker-entry.ts wraps the OpenNext worker)
const BUNDLE_NAME =
  { web: 'cache-worker-entry.js', admin: 'health-worker-entry.js' }[APP_NAME] ?? 'worker.js';
const BUDGET_FILE =
  APP_NAME === 'api' ? 'worker-startup-budget.json' : `worker-startup-budget-${APP_NAME}.json`;

/** Active (non-idle) CPU in ms of a Chrome cpuprofile. */
export function activeMs(profile) {
  const idle = new Set(
    profile.nodes.filter(n => n.callFrame.functionName === '(idle)').map(n => n.id)
  );
  let us = 0;
  profile.samples.forEach((id, i) => {
    if (!idle.has(id)) us += profile.timeDeltas[i] ?? 0;
  });
  return us / 1000;
}

/**
 * The estimate the ABSOLUTE ceiling (main, nightly, no baseline) judges: the MIN of the real ones. The PR-vs-main comparison
 * uses relativeEstimate (the median) instead. A sample of 0 (or less, or NaN) is a
 * profile that recorded nothing, not a fast start; taking it as the minimum made the base read "not measured (base 0)"
 * and failed an unrelated PR (#260, 2026-10-27: samples 127.8, 128.6, 0, 147.2, 124.9). 0 when no sample is real.
 */
export function minSample(xs) {
  const real = xs.filter(x => Number.isFinite(x) && x > 0);
  return real.length ? Math.min(...real) : 0;
}

/**
 * The estimate the PR-vs-main COMPARISON judges: the MEDIAN of the real samples (same filter as minSample: a profile that recorded
 * nothing is not a sample; 0 when none is real). The minimum of 5 is a poor estimator here: on 12 recorded CI runs the 5 samples of
 * ONE bundle span 1 to 15 percent (median 6), and the minimum is the single luckiest of them, so two identical bundles can differ
 * by more than the 1 percent + 2 ms the gate allows (#1526: PR 206.6 vs main 201.9 ms, main alone 201.9 to 215.8; 4 of the last 14
 * runs failed on four branches). The median of 15 interleaved pairs has a false-failure rate under 3 percent in the simulation of
 * docs/design/startup-budget-relative-estimator.md and detects a real +10 ms at 95+ percent. Thresholds are untouched.
 * The ABSOLUTE arm (no baseline) keeps minSample, but nothing runs it for the API Worker today (see the design note).
 */
export function relativeEstimate(xs) {
  const real = xs.filter(x => Number.isFinite(x) && x > 0);
  return real.length ? median(real) : 0;
}

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Verdict on a measurement against the budget; exported for the unit test. */
export function budgetProblems(measured, budget, { skipCpu = false } = {}) {
  const problems = [];
  const check = (key, label, unit) => {
    if (!(measured[key] <= budget[key]))
      problems.push(
        `${label} ${Math.round(measured[key])}${unit} is over the budget of ${budget[key]}${unit}`
      );
  };
  // an app whose budget has no startupCpuMs (the API since STARTUP-REAL-NUMBER-1221) has no absolute CPU ceiling
  if (!skipCpu && typeof budget.startupCpuMs === 'number')
    check('startupCpuMs', 'startup CPU', ' ms');
  check('bundleBytes', 'bundle size', ' B');
  check('bundleGzipBytes', 'gzipped bundle size', ' B');
  return problems;
}

/** A gzipped bundle at or above this share of its budget is warned about (not failed) before it becomes a blocking red. */
export const HEADROOM_WARN_SHARE = 0.95;

/**
 * Size and headroom of the gzipped bundle, printed on every run; `warn` is true from HEADROOM_WARN_SHARE of the budget up to and
 * including the budget itself (over the budget `budgetProblems` already blocks, so no second message). Exported for the unit test.
 * @returns {{ line: string, warn: boolean, share: number, headroom: number }}
 */
export function headroomNotice(app, gzipBytes, budgetGzipBytes) {
  const headroom = budgetGzipBytes - gzipBytes;
  const share = gzipBytes / budgetGzipBytes;
  const pct = (share * 100).toFixed(1);
  const line = `${app} gzipped bundle ${gzipBytes} B of ${budgetGzipBytes} B (${pct}%): headroom ${headroom} B`;
  return { line, warn: share >= HEADROOM_WARN_SHARE && headroom >= 0, share, headroom };
}

/** What this change adds to the gzipped bundle over the base built in the same job (negative: it removes). Printed, never a gate. */
export function bundleGrowthLine(app, gzipBytes, baseGzipBytes, baseRef) {
  const delta = gzipBytes - baseGzipBytes;
  return `${app} gzipped bundle vs ${baseRef}: ${delta >= 0 ? '+' : ''}${delta} B (${baseRef} ${baseGzipBytes} B)`;
}

/** Relative verdict: the PR may be at most `ratio` + `slackMs` slower than the base measured beside it. */
export function relativeProblems(prMs, baseMs, { ratio, slackMs }) {
  if (!(prMs >= 0) || !(baseMs > 0))
    return [`startup CPU not measured (pr ${prMs}, base ${baseMs})`];
  const limit = baseMs * (1 + ratio) + slackMs;
  return prMs <= limit
    ? []
    : [
        `startup CPU ${Math.round(prMs)} ms is over ${Math.round(limit)} ms (base ${Math.round(baseMs)} ms x ${1 + ratio} + ${slackMs} ms, measured in this job)`,
      ];
}

/**
 * Which CPU gate applies. The absolute ceiling is skipped ONLY when a baseline was built and profiled beside the PR (the
 * relative comparison replaces it, because a starved shared runner slows both bundles alike). A baseline that was asked
 * for but could not be built must NOT switch every CPU gate off (it did, on every web PR, until 2026-12-01: the web
 * baseline never built, so neither the 90 ms ceiling nor the comparison ran): the absolute ceiling stays in force.
 */
export function cpuGate({ baselineRequested = false, baseBuilt = false } = {}) {
  if (baseBuilt)
    return {
      mode: 'relative',
      skipAbsoluteCpu: true,
      reason: 'relative-vs-baseline: the baseline was built and profiled in this job',
    };
  if (baselineRequested)
    return {
      mode: 'absolute-baseline-unavailable',
      skipAbsoluteCpu: false,
      reason: 'the baseline could not be built; the absolute ceiling is enforced instead',
    };
  return { mode: 'absolute', skipAbsoluteCpu: false, reason: 'no baseline requested' };
}

/**
 * The whole verdict of a run. Invariant (guard test): the absolute CPU check may be skipped only in `relative` mode with a
 * named reason AND a baseline measurement that the relative check then uses; anything else throws instead of passing green.
 */
export function verdict({ measured, budget, banned = [], gate, baselineMs, prMs }) {
  const skip = gate.skipAbsoluteCpu;
  if (skip && (gate.mode !== 'relative' || !gate.reason || !(baselineMs > 0)))
    throw new Error(
      `startup CPU gate skipped without a named reason and a baseline measurement (mode ${gate.mode}, baseline ${baselineMs}): refusing to pass with every CPU gate off`
    );
  // relative mode compares the PR ESTIMATE with the baseline estimate: both are given, never a silent fall back to the PR minimum
  if (gate.mode === 'relative' && prMs === undefined)
    throw new Error(
      'relative startup CPU comparison without a PR estimate (prMs): refusing to compare the PR minimum with the baseline median'
    );
  // the promise above ("the absolute ceiling stays in force") needs a ceiling: the API has none, so no baseline means no CPU check at all
  const unchecked =
    gate.mode === 'absolute-baseline-unavailable' && typeof budget.startupCpuMs !== 'number';
  return [
    ...budgetProblems(measured, budget, { skipCpu: skip }),
    ...(unchecked
      ? [
          'startup CPU was NOT checked: the baseline could not be built and this app has no absolute ceiling',
        ]
      : []),
    ...banned,
    ...(gate.mode === 'relative' ? relativeProblems(prMs, baselineMs, budget.relative) : []),
  ];
}

/**
 * Samples to verdict, the one place the estimators are wired (main() calls only this): the absolute ceiling reads the MIN of the PR
 * samples, the relative comparison reads the MEDIAN of the PR samples against the MEDIAN of the baseline samples. A test pins both,
 * so a refactor that feeds the comparison the minimum (or drops the baseline median) turns it red.
 * @param {{ samples: number[], baseSamples?: number[], sizes: { bundleBytes: number, bundleGzipBytes: number }, budget: object, banned?: string[], gate: object }} a
 * @returns {{ problems: string[], measured: object, relativeComparison?: { estimator: string, pairs: number, prMs: number, baseMs: number } }}
 */
export function samplesVerdict({ samples, baseSamples, sizes, budget, banned = [], gate }) {
  const measured = { startupCpuMs: minSample(samples), ...sizes };
  const relativeComparison = baseSamples
    ? {
        estimator: 'median',
        pairs: samples.length,
        prMs: relativeEstimate(samples),
        baseMs: relativeEstimate(baseSamples),
      }
    : undefined;
  const problems = verdict({
    measured,
    budget,
    banned,
    gate,
    baselineMs: relativeComparison?.baseMs,
    prMs: relativeComparison?.prMs,
  });
  return { problems, measured, ...(relativeComparison ? { relativeComparison } : {}) };
}

/**
 * MQ-WEB-DRYRUN-1 (M02): `--cpu-report-only` turns every startup-CPU problem into a warning and keeps the size / banned-input problems blocking.
 * Used only for the admin Worker on a push to main, where a single noisy runner reading must not turn main red (the size ceilings are
 * deterministic and stay blocking; the merge-group and pull-request arms keep the CPU check blocking).
 * @returns {{ blocking: string[], reported: string[] }}
 */
export function partitionCpuProblems(problems, cpuReportOnly) {
  if (!cpuReportOnly) return { blocking: problems, reported: [] };
  const isCpu = p => /^startup CPU/.test(p);
  return { blocking: problems.filter(p => !isCpu(p)), reported: problems.filter(isCpu) };
}

/**
 * Inputs that must never reach worker.js, each with the reason. Ruling BUNDLE-BUDGET-9: one `import { z } from 'zod'` put all 64
 * zod locales (261 KB raw, ~42 KB gzip) in the Worker, because esbuild cannot tree-shake a re-exported namespace; the gzip budget
 * caught it only once a few more KB tipped it over. This names the cause on the PR that brings it back, whatever imports it.
 */
export const BANNED_BUNDLE_INPUTS = [
  {
    // The web bundle's server graph is pre-bundled by OpenNext (one opaque input), so this fires on the ENTRY's own inputs only;
    // the size budget is the gate for the rest. Kept for the API/entry case: the Next server SDK is never initialised on a Worker.
    re: /node_modules\/@sentry\/nextjs\//,
    why: '@sentry/nextjs inside a Worker bundle (apps/web/src/lib/sentry-worker-stub.ts, Ruling WEB-COLD-3)',
  },
  {
    re: /node_modules\/zod\/v4\/locales\/(?!en\.js$|index\.js$)[^/]+$/,
    why: 'zod non-English locales (a value import of the `zod` root namespace; apps/api/src/cf/stubs/zod-root.ts, Ruling BUNDLE-BUDGET-9)',
  },
  {
    re: /(node_modules\/@modelcontextprotocol\/sdk\/|\/cf\/modules\/mcp-sdk\.mjs$)/,
    why: 'the MCP server SDK bundled into worker.js; it ships as apps/api/src/cf/modules/mcp-sdk.mjs, loaded on the first MCP call through loadMcpSdk (apps/api/src/lib/lazy-modules.ts)',
  },
  {
    re: /(node_modules\/@(aws-sdk|smithy)\/|\/cf\/modules\/aws-s3\.mjs$)/,
    why: 'the S3 SDK (about 89 KB gzip) bundled into worker.js; it ships as apps/api/src/cf/modules/aws-s3.mjs, loaded on the first upload, signed link or bucket sweep through loadS3 (apps/api/src/lib/lazy-modules.ts)',
  },
  {
    re: /\/cf\/modules\/barcode-shapes\.mjs$/,
    why: 'the barcode shape outlines (about 30 KB gzip) bundled into worker.js; they ship as apps/api/src/cf/modules/barcode-shapes.mjs, loaded on the first shaped barcode through ensureBarcodeShapes (apps/api/src/lib/barcode-shapes.ts)',
  },
  {
    re: /\/cf\/modules\/barcode-shape-masks\.mjs$/,
    why: 'the barcode shape masks (94 KB of base64) bundled into worker.js; they ship as apps/api/src/cf/modules/barcode-shape-masks.mjs, loaded on first use (design note docs/design/api-bundle-barcode-masks-lazy-module.md)',
  },
  {
    re: /\/cf\/modules\/invoice-font\.mjs$/,
    why: 'the invoice font (about 430 KB of hex) bundled into worker.js; it ships as apps/api/src/cf/modules/invoice-font.mjs, loaded on the first Arabic invoice (apps/api/src/lib/invoice-font.ts)',
  },
  {
    re: /\/cf\/modules\/assistant-registry\.mjs$/,
    why: 'the assistant capability registry (about 100 KB) bundled into worker.js; it ships as apps/api/src/cf/modules/assistant-registry.mjs, loaded on first use (design note docs/design/api-bundle-registry-lazy-module.md)',
  },
  {
    re: /(\/cf\/modules\/prisma-meta\.mjs|\/cf-schema\/generated\/prisma-meta\.json)$/,
    why: 'the prisma-lite model metadata (about 29 KB gzip) bundled into worker.js; it ships as apps/api/src/cf/modules/prisma-meta.mjs, loaded on the first prisma-lite read through apps/api/src/cf/prisma-meta.ts (design note docs/design/api-bundle-prisma-meta-lazy-module.md)',
  },
  {
    re: /node_modules\/\.prisma\/client\/query_compiler_bg\.js$/,
    why: 'the Prisma Postgres engine (schema, data model, query compiler; about 52 KB gzip) in worker.js; `npm run db:generate` takes it out (scripts/ci/slim-prisma-client.mjs, design note docs/design/api-bundle-prisma-engine-out.md)',
  },
  {
    re: /node_modules\/(ajv|ajv-formats)\//,
    why: 'ajv in worker.js (about 36 KB gzip, built again for every MCP request); the alias block maps ajv and ajv-formats to apps/api/src/cf/stubs/ajv.ts and ajv-formats.ts, which are checked by tests/unit/ops/api-bundle-ajv-stub.test.ts (plan docs/plans/2026-12-17-api-bundle-headroom.md)',
  },
  {
    re: /node_modules\/semver\//,
    why: 'semver in worker.js (47 files, about 15 KB gzip) for three Node-version checks in jsonwebtoken; the alias block maps it to apps/api/src/cf/stubs/semver.ts, checked by tests/unit/ops/api-bundle-semver-stub.test.ts (plan docs/plans/2026-12-17-api-bundle-headroom.md)',
  },
  {
    re: /node_modules\/(pg|pg-pool|pg-protocol|@prisma\/adapter-pg)\//,
    why: 'the Postgres driver in worker.js, which has no Postgres; the alias block maps it to apps/api/src/cf/stubs/pg.ts (design note docs/design/api-bundle-prisma-engine-out.md)',
  },
];

/**
 * Report only: the biggest contributors to the bundle by package (and the biggest single files), from the esbuild metafile, so a
 * bundle-size failure says where the bytes are instead of leaving a guess. Raw bytes in the output, not gzip.
 */
export function printBundleContributors(metafile, bundleName = 'worker.js', top = 30) {
  const out = Object.entries(metafile?.outputs ?? {}).find(([k]) => k.endsWith(bundleName))?.[1];
  if (!out?.inputs) return;
  const byPkg = new Map();
  const files = [];
  for (const [file, v] of Object.entries(out.inputs)) {
    const bytes = v.bytesInOutput ?? 0;
    files.push([file, bytes]);
    const m = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//g);
    const pkg = m ? m[m.length - 1].replace(/^node_modules\/|\/$/g, '') : '(own code)';
    byPkg.set(pkg, (byPkg.get(pkg) ?? 0) + bytes);
  }
  const fmt = rows => rows.map(([k, b]) => `${String(b).padStart(10)}  ${k}`).join('\n');
  const pkgs = [...byPkg].sort((a, b) => b[1] - a[1]).slice(0, top);
  const biggest = files.sort((a, b) => b[1] - a[1]).slice(0, top);
  console.log(`bundle contributors by package (raw bytes in ${bundleName}):\n${fmt(pkgs)}`);
  console.log(`bundle biggest single inputs:\n${fmt(biggest)}`);
}

/**
 * The OpenNext handler is one prebundled, comment-free input, so the metafile cannot split it. The files it was built from sit on
 * disk under the OpenNext output: size them by package (raw bytes) and list the biggest own files. Report only.
 */
export function printOnDiskContributors(dir, top = 40) {
  const byPkg = new Map();
  const files = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const bytes = statSync(p).size;
        const m = p.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//g);
        if (m) {
          const pkg = m[m.length - 1].replace(/^node_modules\/|\/$/g, '');
          byPkg.set(pkg, (byPkg.get(pkg) ?? 0) + bytes);
        } else files.push([path.relative(dir, p), bytes]);
      }
    }
  };
  try {
    walk(dir);
  } catch {
    return;
  }
  const fmt = rows => rows.map(([k, b]) => `${String(b).padStart(10)}  ${k}`).join('\n');
  console.log(
    `on-disk packages under ${dir}:\n${fmt([...byPkg].sort((a, b) => b[1] - a[1]).slice(0, top))}`
  );
  console.log(
    `on-disk biggest own files:\n${fmt(files.sort((a, b) => b[1] - a[1]).slice(0, top))}`
  );
}

/**
 * QUEUE-RED-ROOTS / OPTIMIZE-1221. Report only: the top contributors to the GZIPPED Worker size, measured for real (each file under the OpenNext
 * output is gzipped on its own, then grouped by package), because the raw-byte reports above rank by weight that gzips away and the
 * prebundled OpenNext handler hides its inputs from the metafile. `.open-next/assets` (static files, not in the Worker) is skipped.
 * Returns { found, pkgs, files } (rows of [name, gzipBytes]) and prints them; a missing directory prints one line saying so.
 */
export function printGzipContributors(dir, top = 30, log = console.log) {
  const byPkg = new Map();
  const files = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!(d === dir && (e.name === 'assets' || e.name === 'cache'))) walk(p);
      } else if (e.isFile() && /\.(m?js|cjs|json|wasm|bin)$/.test(e.name)) {
        const gz = gzipSync(readFileSync(p)).length;
        files.push([path.relative(dir, p), gz]);
        const m = p.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//g);
        const pkg = m ? m[m.length - 1].replace(/^node_modules\/|\/$/g, '') : '(own code)';
        byPkg.set(pkg, (byPkg.get(pkg) ?? 0) + gz);
      }
    }
  };
  try {
    walk(dir);
  } catch {
    log(`gzip contributors: ${dir} is not there (nothing to report)`);
    return { found: false, pkgs: [], files: [] };
  }
  const fmt = rows => rows.map(([k, b]) => `${String(b).padStart(10)}  ${k}`).join('\n');
  const pkgs = [...byPkg].sort((a, b) => b[1] - a[1]).slice(0, top);
  const biggest = files.sort((a, b) => b[1] - a[1]).slice(0, top);
  log(
    `gzip contributors by package (top ${top}, gzip bytes of each file, under ${dir}):\n${fmt(pkgs)}`
  );
  log(`gzip contributors by file (top ${top}):\n${fmt(biggest)}`);
  return { found: true, pkgs, files: biggest };
}

/** OPTIMIZE-1221: a size inside the ceiling but past `pct` of it is a warning (the next PR will trip it); over the ceiling is the blocking problem already. */
export function nearCeilingWarnings(measured, budget, pct = 0.95) {
  const out = [];
  for (const [key, label] of [
    ['bundleBytes', 'bundle size'],
    ['bundleGzipBytes', 'gzipped bundle size'],
  ]) {
    const used = measured[key] / budget[key];
    if (measured[key] <= budget[key] && used >= pct)
      out.push(
        `${label} is at ${(used * 100).toFixed(1)}% of the ceiling (${measured[key]} of ${budget[key]} B); keep it under ${pct * 100}%`
      );
  }
  return out;
}

/**
 * Report only: which built server chunks mention a given module path, with a little context. A duplicated module (the same
 * catalogue in two layers) shows up as several consumer chunks; the importer is then one grep away.
 */
export function printChunkConsumers(dir, needle, ctx = 140) {
  const hits = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p);
      } else if (e.name.endsWith('.js') && p.includes('.next/server/chunks')) {
        const text = readFileSync(p, 'utf8');
        const at = text.indexOf(needle);
        if (at >= 0 && !p.includes('_json_'))
          hits.push(
            `${path.relative(dir, p)}: ...${text.slice(Math.max(0, at - ctx), at + ctx).replace(/\s+/g, ' ')}...`
          );
      }
    }
  };
  try {
    walk(dir);
  } catch {
    return;
  }
  console.log(`chunks that mention ${needle}:\n${hits.slice(0, 12).join('\n')}`);
}

/** Verdict on the esbuild metafile of the dry-run: one problem per banned input class present in worker.js. */
export function bannedInputProblems(metafile, bundleName = 'worker.js') {
  const out = Object.entries(metafile?.outputs ?? {}).find(([k]) => k.endsWith(bundleName))?.[1];
  if (!out) return [`bundle metafile has no ${bundleName} output`];
  const inputs = Object.keys(out.inputs ?? {});
  return BANNED_BUNDLE_INPUTS.flatMap(({ re, why }) => {
    const hits = inputs.filter(f => re.test(f));
    return hits.length ? [`${hits.length} banned bundle input(s): ${why}; e.g. ${hits[0]}`] : [];
  });
}

/**
 * LAZY-LOAD-COST-STANDARD-1221: modules the API Worker must NOT evaluate in its global scope. Each is reached only through a dynamic
 * import(), so its evaluation (measured in the startup CPU profile) is paid by the first request that needs it, not by every cold start.
 * `staticStartupProblems` walks the esbuild metafile along STATIC imports only (`import-statement`, `require-call`) from the Worker entry.
 */
export const LAZY_AT_STARTUP = [
  {
    re: /packages\/shared\/src\/smart-layer-kit\.ts$/,
    why: 'the Smart Layer engine loads on assistant requests and its two crons only (routes/index.ts lazyRouter, cf/cron.ts dynamic import)',
  },
];

/** One problem per LAZY_AT_STARTUP module that a static import chain from the entry reaches, with the chain. */
export function staticStartupProblems(
  metafile,
  entrySuffix = 'src/worker.ts',
  lazy = LAZY_AT_STARTUP
) {
  const inputs = metafile?.inputs ?? {};
  const entry = Object.keys(inputs).find(k => k.endsWith(entrySuffix));
  if (!entry) return [`bundle metafile has no ${entrySuffix} input`];
  const prev = new Map([[entry, null]]);
  const queue = [entry];
  while (queue.length) {
    const f = queue.shift();
    for (const im of inputs[f]?.imports ?? []) {
      if (im.external || im.kind === 'dynamic-import' || prev.has(im.path)) continue;
      prev.set(im.path, f);
      queue.push(im.path);
    }
  }
  return lazy.flatMap(({ re, why }) => {
    const hit = [...prev.keys()].find(f => re.test(f));
    if (!hit) return [];
    const chain = [];
    for (let n = hit; n; n = prev.get(n)) chain.unshift(n);
    return [`${hit} is imported statically at startup (${why}): ${chain.join(' -> ')}`];
  });
}

/**
 * Stand-ins (the alias block of apps/api/wrangler.jsonc) that were checked against ONE known caller each. The metafile says who
 * imports them; a new importer would get a stand-in instead of the real package and nobody would know. Plan
 * docs/plans/2026-12-17-api-bundle-headroom.md; guard tests tests/unit/ops/api-bundle-{ajv,semver}-stub.test.ts.
 */
export const STAND_IN_IMPORTERS = [
  {
    stub: /(^|\/)src\/cf\/stubs\/semver\.ts$/,
    allowed:
      /node_modules\/jsonwebtoken\/lib\/(psSupported|asymmetricKeyDetailsSupported|rsaPssKeyDetailsSupported)\.js$/,
    why: 'the semver stand-in answers only the three Node-version questions of jsonwebtoken',
  },
  {
    stub: /(^|\/)src\/cf\/stubs\/ajv(-formats)?\.ts$/,
    allowed: /node_modules\/@modelcontextprotocol\/sdk\/dist\/esm\/validation\/ajv-provider\.js$/,
    why: 'the ajv stand-ins exist only for the MCP SDK default validator, which is read only by elicitInput',
  },
];

/** One problem per stand-in that something other than its checked caller imports (from `inputs[].imports` of the metafile). */
export function standInImporterProblems(metafile) {
  const problems = [];
  for (const { stub, allowed, why } of STAND_IN_IMPORTERS) {
    const strangers = Object.entries(metafile?.inputs ?? {})
      .filter(([, v]) => (v.imports ?? []).some(i => stub.test(i.path)))
      .map(([f]) => f)
      .filter(f => !allowed.test(f));
    if (strangers.length)
      problems.push(
        `${strangers.length} unexpected importer(s) of a stand-in: ${why}; e.g. ${strangers[0]}`
      );
  }
  return problems;
}

// Fake values only: just enough for config/index.ts to pass its NODE_ENV=production checks.
const PROBE_BINDINGS = {
  NODE_ENV: 'production',
  WEB_URL: 'https://ebda.app',
  ADMIN_URL: 'https://store.ebda.app',
  API_URL: 'https://api.ebda.app',
  BUILD_COMMIT_SHA: 'budget',
  TRUST_PROXY_HOPS: '1',
  SEARCH_SEMANTIC_ENABLED: 'false',
  JWT_SECRET: 'budget-only-jwt-secret-0123456789abcdef',
  ENCRYPTION_KEY: '0'.repeat(64),
  TAP_API_KEY: 'k',
  TAP_SECRET_KEY: 's',
  TAP_WEBHOOK_SECRET: 'budget-only-tap-webhook-secret',
};

async function profileOnce(outdir, compat) {
  // Miniflare 5 takes a new options shape: convert the v4-shaped options below with its own converter.
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const files = readdirSync(outdir);
  const mods = files
    .filter(f => f === BUNDLE_NAME || f.endsWith('.wasm') || f.endsWith('.bin'))
    .map(f => ({
      type: f.endsWith('.wasm') ? 'CompiledWasm' : f.endsWith('.bin') ? 'Data' : 'ESModule',
      path: path.join(outdir, f),
    }));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: 'profiler',
      compatibilityDate: compat.date,
      compatibilityFlags: compat.flags,
      modulesRoot: outdir,
      modules: [
        {
          type: 'ESModule',
          path: path.join(outdir, '__budget_entry.mjs'),
          contents: `export default { async fetch() {
          try { await import("./${BUNDLE_NAME}"); return new Response("ok"); }
          catch (e) { return new Response("ERR " + (e && e.stack || e), { status: 500 }); } } }`,
        },
        ...mods,
      ],
      bindings: PROBE_BINDINGS,
      inspectorPort: 0,
    })
  );
  try {
    await mf.ready;
    const WS = globalThis.WebSocket ?? (await import('ws')).default;
    const ws = new WS(new URL('/core:user:profiler', (await mf.getInspectorURL()).href));
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    const stopped = new Promise(res =>
      ws.addEventListener('message', e => {
        const d = JSON.parse(e.data);
        if (d.id === 3) res(d.result.profile);
      })
    );
    ws.send(JSON.stringify({ id: 1, method: 'Profiler.enable' }));
    ws.send(
      JSON.stringify({ id: 4, method: 'Profiler.setSamplingInterval', params: { interval: 100 } })
    );
    ws.send(JSON.stringify({ id: 2, method: 'Profiler.start' }));
    const res = await mf.dispatchFetch('https://example.com');
    const body = await res.text();
    ws.send(JSON.stringify({ id: 3, method: 'Profiler.stop' }));
    const profile = await stopped;
    ws.close();
    // A Worker that throws while starting would measure only the part that ran: never a pass.
    if (!res.ok) throw new Error(`the Worker did not start: ${body.slice(0, 500)}`);
    return activeMs(profile);
  } finally {
    await mf.dispose();
  }
}

/**
 * The env wrangler runs under: the storefront, admin and API deploys load scripts/ci/esbuild-utf8.cjs so the bundle carries
 * UTF-8 text instead of \uXXXX escapes (see that file); the measurement must build the bundle the way the deploy does.
 */
function wranglerEnv() {
  if (APP_NAME !== 'web' && APP_NAME !== 'admin' && APP_NAME !== 'api') return process.env;
  const preload = `--require ${path.join(ROOT, 'scripts/ci/esbuild-utf8.cjs')}`;
  return {
    ...process.env,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, preload].filter(Boolean).join(' '),
  };
}

/** Build `ref` into a throwaway worktree that borrows this checkout's installed deps. Returns { dir, outdir }. */
function buildBaseline(ref, config) {
  const sh = (cmd, args, cwd = ROOT, env = process.env) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0)
      throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const remoteRef = ref.replace(/^origin\//, '');
  if (ref.startsWith('origin/')) {
    // Shallow only inside Actions (CI's checkout is shallow already); never on a developer/agent repo.
    const shallow = process.env.GITHUB_ACTIONS === 'true' ? ['--depth=1'] : [];
    sh('git', ['fetch', '--no-tags', ...shallow, 'origin', remoteRef]);
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'ebda-startup-base-'));
  sh('git', [
    'worktree',
    'add',
    '--detach',
    '--force',
    dir,
    ref.startsWith('origin/') ? 'FETCH_HEAD' : ref,
  ]);
  // Borrow installed deps and built workspace packages by hardlink-copy (cp -a -l, which keeps node_modules/.bin symlinks as symlinks; plain cp -a across devices), NEVER by
  // symlink: Turbopack refuses to compile files outside the base worktree's root, and a symlinked node_modules resolves
  // there ("Could not find the Next.js package (next/package.json)"), so the web/admin baseline never built (2026-12-01).
  for (const rel of [
    'node_modules',
    `apps/${APP_NAME}/node_modules`,
    ...readdirSync(path.join(ROOT, 'packages')).flatMap(p => [
      `packages/${p}/node_modules`,
      `packages/${p}/dist`,
    ]),
  ]) {
    const from = path.join(ROOT, rel);
    const to = path.join(dir, rel);
    try {
      statSync(from);
    } catch {
      continue; /* absent in this checkout: nothing to borrow */
    }
    rmSync(to, { recursive: true, force: true });
    const linked = spawnSync('cp', ['-a', '-l', from, to], { encoding: 'utf8' });
    if (linked.status !== 0) {
      rmSync(to, { recursive: true, force: true });
      sh('cp', ['-a', from, to]);
    }
  }
  const outdir = mkdtempSync(path.join(tmpdir(), 'ebda-startup-base-out-'));
  if (APP_NAME === 'web' || APP_NAME === 'admin') {
    // The OpenNext Workers (storefront, merchant admin) only exist after the deploy's own generator + OpenNext build (same env as ci.yml's dry-run job).
    const env = { ...process.env, OPENNEXT_CACHE: 'true', CF_SETUP_SKIP_DEPS: '1' };
    for (const script of ['scripts/cf-setup-local.sh', 'scripts/cf-build.sh'])
      sh('bash', [script, APP_NAME], dir, env);
  }
  sh(
    'npx',
    ['wrangler', 'deploy', '--dry-run', '--config', config, '--outdir', outdir],
    path.join(dir, 'apps', APP_NAME),
    // The preload comes from THIS checkout: the baseline (origin/main) may not have scripts/ci/esbuild-utf8.cjs yet.
    wranglerEnv()
  );
  return { dir, outdir };
}

async function main() {
  const arg = n => {
    const i = process.argv.indexOf(`--${n}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const runs = Number(arg('runs') ?? 5);
  const config = arg('config') ?? 'wrangler.jsonc';
  const budget = JSON.parse(readFileSync(path.join(ROOT, 'scripts/ci', BUDGET_FILE), 'utf8'));
  const outdir = mkdtempSync(path.join(tmpdir(), 'ebda-startup-budget-'));
  try {
    const built = spawnSync(
      'npx',
      [
        'wrangler',
        'deploy',
        '--dry-run',
        '--config',
        config,
        '--outdir',
        outdir,
        '--metafile',
        path.join(outdir, 'meta.json'),
      ],
      {
        cwd: API,
        encoding: 'utf8',
        env: wranglerEnv(),
      }
    );
    if (built.status !== 0)
      throw new Error(`wrangler dry-run failed:\n${built.stdout}\n${built.stderr}`);
    const bundle = path.join(outdir, BUNDLE_NAME);
    const metafile = JSON.parse(readFileSync(path.join(outdir, 'meta.json'), 'utf8'));
    printBundleContributors(metafile, BUNDLE_NAME);
    printOnDiskContributors(path.join(API, '.open-next', 'server-functions'));
    printGzipContributors(path.join(API, '.open-next'));
    printChunkConsumers(path.join(API, '.open-next', 'server-functions'), 'messages/ar.json');
    const banned = [
      ...bannedInputProblems(metafile, BUNDLE_NAME),
      ...standInImporterProblems(metafile),
      ...(APP_NAME === 'api' ? staticStartupProblems(metafile) : []),
    ];
    // web, admin and api must be built with scripts/ci/esbuild-utf8.cjs: no silent fall back to the ~300-550 KB bigger escaped bundle.
    {
      const esc = utf8EscapeProblems(readFileSync(bundle, 'utf8'), BUNDLE_NAME);
      if (esc.length > 0) throw new Error(esc.join('\n'));
    }
    const bytes = statSync(bundle).size;
    const gzip = gzipSync(readFileSync(bundle)).length;
    const cfg = readFileSync(path.join(API, config), 'utf8');
    const compat = {
      date: /"compatibility_date":\s*"([^"]+)"/.exec(cfg)?.[1],
      flags: [
        ...(/"compatibility_flags":\s*\[([^\]]*)\]/.exec(cfg)?.[1] ?? '').matchAll(/"([^"]+)"/g),
      ].map(m => m[1]),
    };
    const baselineRef = arg('baseline-ref');
    let base;
    let baseGzip;
    let baselineFailed = false;
    let baselineError;
    const samples = [];
    const baseSamples = [];
    try {
      if (baselineRef) {
        try {
          base = buildBaseline(baselineRef, config);
          // read before the base folders are removed below
          baseGzip = gzipSync(readFileSync(path.join(base.outdir, BUNDLE_NAME))).length;
        } catch (err) {
          // The baseline borrows THIS checkout's installed deps, so a PR that REMOVES a dependency main still
          // imports cannot build main ("Could not resolve 'resend'"). The PR's own build above succeeded, so
          // say so loudly, enforce the size budgets, and skip the CPU comparison (no baseline to compare with).
          baselineFailed = true;
          baselineError = String(err);
          // Loud: the FULL error (annotation-escaped). The absolute ceiling is enforced instead where the app has one; else the verdict is red.
          console.warn(
            `::warning title=baseline ${baselineRef} did not build::${baselineError.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}%0AStartup CPU is NOT compared with the baseline; the ABSOLUTE ceiling is enforced instead (${budget.startupCpuMs ?? 'this app has none, so the check is red'}).`
          );
          console.error(`baseline ${baselineRef} did not build, full error:\n${baselineError}`);
        }
      }
      // Alternate PR/base so a load spike hits both, never just one side.
      for (let i = 0; i < runs; i++) {
        samples.push(await profileOnce(outdir, compat));
        if (base) baseSamples.push(await profileOnce(base.outdir, compat));
      }
    } finally {
      if (base) {
        spawnSync('git', ['worktree', 'remove', '--force', base.dir], { cwd: ROOT });
        rmSync(base.dir, { recursive: true, force: true });
        rmSync(base.outdir, { recursive: true, force: true });
      }
    }
    const gate = cpuGate({ baselineRequested: !!baselineRef, baseBuilt: !!base });
    // measured.startupCpuMs is the MIN of the runs and feeds the ABSOLUTE ceiling only (scheduler noise only adds CPU time; no baseline
    // to pair with). The PR-vs-main comparison judges the medians (relativeComparison): both come out of samplesVerdict.
    const { problems, measured, relativeComparison } = samplesVerdict({
      samples,
      baseSamples: base ? baseSamples : undefined,
      sizes: { bundleBytes: bytes, bundleGzipBytes: gzip },
      budget,
      banned,
      gate,
    });
    console.log(`startup CPU gate: ${gate.mode} (${gate.reason})`);
    const record = {
      measured,
      cpuGate: {
        mode: gate.mode,
        reason: gate.reason,
        ...(baselineFailed ? { baselineError } : {}),
      },
      samplesMs: samples.map(s => Math.round(s * 10) / 10),
      ...(base
        ? {
            baseline: {
              ref: baselineRef,
              bundleGzipBytes: baseGzip,
              startupCpuMs: minSample(baseSamples),
              medianMs: relativeEstimate(baseSamples),
              samplesMs: baseSamples.map(s => Math.round(s * 10) / 10),
            },
            // what the comparison judged: the median of every interleaved pair on each side (see relativeEstimate)
            relativeComparison,
          }
        : {}),
      budget: {
        startupCpuMs: budget.startupCpuMs,
        bundleBytes: budget.bundleBytes,
        bundleGzipBytes: budget.bundleGzipBytes,
      },
    };
    console.log(JSON.stringify(record, null, 2));
    const out = arg('record');
    if (out) writeFileSync(out, JSON.stringify(record, null, 2) + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) {
      writeFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### ${APP_NAME} Worker startup budget\n\n| metric | measured | budget |\n|---|---|---|\n| startup CPU (min of ${runs}) | ${measured.startupCpuMs.toFixed(1)} ms | ${budget.startupCpuMs === undefined ? 'none (relative + deploy gate)' : `${budget.startupCpuMs} ms`} |\n${base ? `| vs main, median of ${samples.length} pairs | ${relativeEstimate(samples).toFixed(1)} ms vs ${relativeEstimate(baseSamples).toFixed(1)} ms | +${(budget.relative.ratio * 100).toFixed(0)}% + ${budget.relative.slackMs} ms |\n` : ''}| bundle | ${bytes} B | ${budget.bundleBytes} B |\n| bundle gzip | ${gzip} B | ${budget.bundleGzipBytes} B |\n`,
        { flag: 'a' }
      );
    }
    const headroom = headroomNotice(APP_NAME, measured.bundleGzipBytes, budget.bundleGzipBytes);
    console.log(headroom.line);
    if (base)
      console.log(bundleGrowthLine(APP_NAME, measured.bundleGzipBytes, baseGzip, baselineRef));
    if (process.env.GITHUB_STEP_SUMMARY)
      writeFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `\n${headroom.warn ? '**Warning, close to the budget:** ' : ''}${headroom.line}\n`,
        { flag: 'a' }
      );
    if (headroom.warn)
      console.log(
        `::warning title=${APP_NAME} bundle near its budget::${headroom.line}. A raise needs a Ruling; trim the bundle first.`
      );
    const { blocking, reported } = partitionCpuProblems(
      problems,
      process.argv.includes('--cpu-report-only')
    );
    for (const w of nearCeilingWarnings(measured, budget))
      console.log(`::warning title=${APP_NAME} Worker size near its ceiling::${w}`);
    if (reported.length)
      console.log(
        `::warning title=${APP_NAME} startup CPU (report only, not blocking)::${reported.join('; ')}`
      );
    if (blocking.length) {
      console.error(`Worker startup budget exceeded:\n- ${blocking.join('\n- ')}`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    err => {
      console.error(err);
      process.exit(1);
    }
  );
}
