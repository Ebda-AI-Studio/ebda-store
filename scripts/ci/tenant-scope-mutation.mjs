#!/usr/bin/env node
// MUTATION PROOF for tenant isolation (canon D09-033 / Decision 10: "a two-store test fails if the scope is removed"), run in CI on workerd + D1/DO SQLite
// (rule M11, the production runtime; no look-alike). A guard nobody ever saw fail is a preference, so this script SEES it fail, every run:
//   0. CONTROL   the two-store files pass on the unmodified tree (otherwise a red mutation proves nothing).
//   1..n MUTATION each entry in MUTATIONS removes ONE layer of the store scope from the real source; the two-store files must then FAIL with real
//                test failures (a crash, a type error or a timeout is NOT accepted as "the test caught it"). The source is restored in a `finally` and on
//                SIGINT/SIGTERM, and verified byte-identical afterwards.
// Any mutation that survives (tests still green) or whose anchor text moved (not found exactly once) fails the run. Add a mutation here when a new scope layer
// is added; renaming code the anchor points at fails loudly instead of silently dropping the proof.
//   node scripts/ci/tenant-scope-mutation.mjs [--only <id>] [--list]      run from the repo root; ~1 min (one vitest start per entry)
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API = path.join(ROOT, 'apps/api');
export const TESTS = [
  'workers-do/two-store-isolation.test.ts',
  'workers-do/tenant-unresolved-id.test.ts',
];

/** Each mutation: the file, the exact text to replace (must occur exactly once), what to put there, and why removing it must be caught. */
export const MUTATIONS = [
  {
    id: 'do-bind-foreign-store',
    file: 'apps/api/src/cf/store-do/store-do.ts',
    find: 'if (row && row.v !== storeId) throw new StoreMismatch();',
    replace: '/* MUTATION: foreign-store refusal removed */',
    why: 'StoreDO.bind() no longer refuses a second, different store id (layer 1: every entry point answers STORE_MISMATCH)',
  },
  {
    id: 'do-bind-unresolved-id',
    file: 'apps/api/src/cf/store-do/store-do.ts',
    find: "if (typeof storeId !== 'string' || !ID_RE.test(storeId))\n      throw new StoreError('PRODUCT_NOT_FOUND', 404);",
    replace: '/* MUTATION: unresolved-id refusal removed */',
    why: 'an undefined / empty / malformed store id is no longer refused and binds the instance (resolvers must throw/404, never default)',
  },
  {
    id: 'write-engine-create-store-scope',
    file: 'packages/repo/src/prisma-lite/writes.ts',
    find: '    else if (values.storeId !== this.ownStoreId)\n      throw new Error("prisma-lite: a write may only carry this store\'s storeId");',
    replace: '    /* MUTATION: own-store guard on create removed */',
    why: 'a create carrying another store id is accepted (layer 2: the WriteEngine own-store guard)',
  },
  {
    id: 'write-engine-update-store-scope',
    file: 'packages/repo/src/prisma-lite/writes.ts',
    find: '    if (\n      this.ownStoreId !== undefined &&\n      data.storeId !== undefined &&\n      data.storeId !== this.ownStoreId\n    )\n      throw new Error("prisma-lite: a write may only carry this store\'s storeId");',
    replace: '    /* MUTATION: own-store guard on update removed */',
    why: 'an update that moves a row to another store id is accepted (layer 2, update path)',
  },
];

/** Number of failing TESTS in a vitest run's output (undefined when the run crashed before reporting): handles every summary shape. */
export function failedCount(out) {
  return /^\s*Tests\s+.*?(\d+) failed/m.exec(out.replace(/\x1b\[[0-9;]*m/g, ''))?.[1];
}

function vitest() {
  const r = spawnSync(
    'npx',
    ['vitest', 'run', '--config', 'vitest.workers-do.config.mts', '--retry=0', ...TESTS],
    {
      cwd: API,
      encoding: 'utf8',
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0' },
      maxBuffer: 64 * 1024 * 1024,
      timeout: 8 * 60 * 1000,
    }
  );
  // strip ANSI colour codes: the CI reporter prints `Tests  1 failed | 1 passed (2)`, local runs print other shapes
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');
  return {
    status: r.status,
    out,
    failedTests: failedCount(out),
  };
}

export function applyMutation(src, m) {
  const parts = src.split(m.find);
  if (parts.length !== 2)
    throw new Error(
      `anchor for "${m.id}" found ${parts.length - 1} times in ${m.file} (need exactly 1): the code moved, update the mutation`
    );
  return parts.join(m.replace);
}

function main(argv) {
  if (argv.includes('--list')) {
    for (const m of MUTATIONS) console.log(`${m.id}\t${m.file}\t${m.why}`);
    return 0;
  }
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
  const todo = MUTATIONS.filter(m => !only || m.id === only);
  if (!todo.length) {
    console.error(`no mutation "${only}"`);
    return 2;
  }

  const originals = new Map(); // file -> original text, for restore
  const restore = () => {
    for (const [f, t] of originals) writeFileSync(path.join(ROOT, f), t);
  };
  for (const sig of ['SIGINT', 'SIGTERM'])
    process.on(sig, () => {
      restore();
      process.exit(130);
    });

  const verdict = [];
  try {
    console.log('control: two-store files on the unmodified tree');
    const control = vitest();
    if (control.status !== 0) {
      console.error(control.out.slice(-4000));
      console.error('FAIL: the control run is not green, so no mutation result can be trusted');
      return 1;
    }
    for (const m of todo) {
      const abs = path.join(ROOT, m.file);
      const original = readFileSync(abs, 'utf8');
      originals.set(m.file, original);
      writeFileSync(abs, applyMutation(original, m));
      let res;
      try {
        res = vitest();
      } finally {
        writeFileSync(abs, original);
      }
      if (readFileSync(abs, 'utf8') !== original) throw new Error(`could not restore ${m.file}`);
      const caught = res.status !== 0 && Number(res.failedTests) > 0;
      verdict.push({ id: m.id, caught, status: res.status, failedTests: res.failedTests });
      console.log(
        `${caught ? 'KILLED  ' : 'SURVIVED'} ${m.id}: ${m.why}${caught ? ` (${res.failedTests} failing test(s))` : ` (exit ${res.status}, no failing test: ${res.status === 0 ? 'the scope can be removed without a test noticing' : 'crashed instead of failing a test'})`}`
      );
      if (!caught) console.error(res.out.slice(-2500));
    }
  } finally {
    restore();
  }
  const bad = verdict.filter(v => !v.caught);
  if (bad.length) {
    console.error(
      `\ntenant-scope-mutation: ${bad.length}/${verdict.length} mutation(s) NOT caught: ${bad.map(b => b.id).join(', ')}`
    );
    return 1;
  }
  console.log(
    `\ntenant-scope-mutation: all ${verdict.length} scope-removal mutations are caught by the two-store tests`
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main(process.argv.slice(2)));
