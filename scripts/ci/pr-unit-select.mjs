#!/usr/bin/env node
/**
 * CI-LEAN-1: which unit tests does a PULL REQUEST push need? (the merge queue runs the full suite on latest main anyway)
 *
 * The PR lane used to run all of tests/unit (1.6k cross-app pin files) on every code PR, and a packages/shared|database change
 * fanned out to the whole suite on 3 shards. This picks the RELATED tests instead, for `vitest related`:
 *   - the changed source files themselves (vitest follows the import graph to every test that reaches them), and
 *   - every test file that REFERENCES a changed path by text (the pin tests read workflows, scripts, configs and sources with
 *     fs, which the import graph cannot see): full path, extensionless path, and the parent directory of a file 3+ deep.
 * FAILS CLOSED to the existing full affected-paths run (`mode=full`): a root file, any package.json / tsconfig / vitest or other
 * *.config.* file, a prisma schema or migration, an empty/unreadable diff, a git error, or more than MAX_TESTS referenced tests.
 *
 * SCOPE: only tests the FULL unit job runs may be listed (scripts/ci/unit-scope.mjs derives the roots from ci.yml and the excludes from
 * vitest.config.ts); the run itself uses scripts/ci/vitest.pr-related.config.ts, so tests/integration can never reach the unit job.
 * DOCS: a code+docs diff feeds the doc paths into the reference search too (doc-pin tests read docs/*.md by path); docs-only starts no unit job.
 * REPO-WIDE (register row 800): a test that walks the whole tree is neither imported nor named by the file that breaks it. Every test that reads the whole
 * repo (WHOLE_REPO below, no hand-kept list) is added to each PR; on a docs-only PR the `Repo guards` job runs the ones that can notice docs.
 *
 * Output (key=value; also appended to $GITHUB_OUTPUT): unit_mode=related|full, unit_shards=1|2|3 (UNIT-SHARDS-1: `full` is always 3; related
 * counts the referencing tests plus the repo-wide guards), unit_selected, unit_related=<NEWLINE-separated list, heredoc form>. Node builtins only (runs in the `changes` job before any npm ci).
 * CLI: node scripts/ci/pr-unit-select.mjs --base <sha> [--docs-list <file>]
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { markedGuards } from './guard-marks.mjs';
import { narrowScanners, scannerTests } from './pre-push-plan.mjs';
import { loadScope, inUnitScope } from './unit-scope.mjs';

/** More referenced test files than this and the whole suite runs (a list that long is "everything" anyway). */
export const MAX_TESTS = 400;

/**
 * UNIT-SHARDS-1: how many runners the PR unit job uses, from the number of selected test files (SHARD_TWO_AT / SHARD_THREE_AT, set from the
 * timings of recent runs: see the PR body). One runner paid its set-up once but ran 30 to 44 minutes when the selection was suite-sized
 * (job limit 45); three shards of the full suite took 12 to 17 minutes. At least 1, never more than 3: zero selected is ONE shard (an empty
 * matrix would skip the job, and a skipped job must never read as a pass).
 */
// `selected` = the referencing tests (capped by MAX_TESTS, over it the run is `full`) PLUS the repo-wide guards of tests/repo-wide-guards.txt, so
// the 2-shard point is (SHARD_TWO_AT - that list) referencing tests and every scanner added to the list moves it down by one (249 with the 351
// listed on main before this change, 229 with 371; see tests/unit/ci-pr-unit-select.test.ts, which computes it from the real list). A `full` run is always three.
export const SHARD_TWO_AT = 600;
export const SHARD_THREE_AT = 800;
/** A `full` run is the whole affected suite whatever the count (401 or 939 referencing tests run the same paths): always 3 shards. */
export const shardsFor = r => (r.mode === 'full' ? 3 : shardCount(r.selected ?? 0));
export function shardCount(selected) {
  if (!Number.isFinite(selected) || selected < SHARD_TWO_AT) return 1;
  return selected < SHARD_THREE_AT ? 2 : 3;
}
const DOCS_ONLY = /^(docs\/|.*\.md$|\.github\/ISSUE_TEMPLATE\/|\.vscode\/|\.editorconfig$)/;
const LEAN_ROOTS = /^(apps|packages|tests|scripts|\.github)\//;
const CONFIG_BASENAME =
  /(^|\/)(package\.json|package-lock\.json|tsconfig[^/]*\.json|vitest[^/]*\.[cm]?[jt]s|[^/]+\.config\.[cm]?[jt]s|\.npmrc|\.nvmrc)$/;
const PRISMA_INPUT = /^packages\/database\/prisma\//;
const TEST_GLOBS = [
  '*.test.ts',
  '*.test.tsx',
  '*.test.mjs',
  '*.test.js',
  '*.spec.ts',
  '*.spec.tsx',
];

/**
 * Tests that must run whenever a path matches, because they walk a tree instead of importing or naming the changed file (the import graph and the
 * text search below cannot see them). API-NODE-LOAD-1: the Node-build import guard walks everything reachable from apps/api/src/index.ts, so any
 * apps/api/src change (or the wrangler alias block it derives its list from) must run it, else it would be green by never running on the PR that breaks it.
 */
export const ALWAYS_WITH = [
  {
    when: /^apps\/api\/(src\/|wrangler\.jsonc$)/,
    test: 'tests/unit/api-node-build-imports.test.ts',
  },
  // CI-SPEED-1: the provenance fixture suite (scripts/ci/test-review-provenance.mjs, run by review-provenance-ci.test.ts through a child process, so
  // neither the import graph nor a text reference finds it) walks every non-test source file under the money dirs and fails on a money-looking one
  // that is not on scripts/ci/deploy-change-paths.json. A PR that adds such a file passed its lane and ejected two queue runs (unit shard 2/3).
  {
    when: /^(apps\/api\/src\/(services|lib)\/|packages\/(shared\/src|repo\/src\/do)\/|scripts\/ci\/(review-provenance|test-review-provenance|deploy-change-paths))/,
    test: 'tests/unit/review-provenance-ci.test.ts',
  },
];

const isTestFile = f => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f);

/** Pure: changed files -> { mode, reason } before any git grep. */
export function precheck(files) {
  const all = files.map(f => f.trim()).filter(Boolean);
  const code = all.filter(f => !DOCS_ONLY.test(f));
  const docs = all.filter(f => DOCS_ONLY.test(f));
  if (all.length === 0) return { mode: 'full', reason: 'empty diff', code, docs };
  const full = code.find(
    f => !LEAN_ROOTS.test(f) || CONFIG_BASENAME.test(f) || PRISMA_INPUT.test(f)
  );
  if (full) return { mode: 'full', reason: `${full} can move every test`, code, docs };
  return { mode: 'related', reason: '', code, docs };
}

/** Pure: the text a test may use to point at a changed file. */
export function needles(code) {
  const out = new Set();
  for (const f of code) {
    out.add(f);
    out.add(f.replace(/\.[cm]?[jt]sx?$/, ''));
    const parts = f.split('/');
    if (parts.length >= 4) out.add(parts.slice(0, -1).join('/'));
  }
  return [...out].filter(n => n.length >= 6);
}

/**
 * The guards that read the WHOLE repo: they list or search it with git, or run a guard of scripts/foundation. By content, no hand-kept list. The other
 * scanners walk one directory: they are listed by hand in tests/repo-wide-guards.txt (REPO-WIDE-GUARDS-2: every one runs on a code PR, a docs-only PR
 * runs the core entries only). Cost: 273 scanners took 276 s on a hosted machine once (run 48103921402); the unit step of this PR with all of them took 287 s.
 */
export const WHOLE_REPO =
  /git[ '",]+(ls-files|grep)\b|['"`]ls-files['"`]|['"`]grep['"`]|scripts\/foundation\/[\w-]+\.mjs/;
/** The repo-wide guards that could notice this diff (all of them unless it is only docs, workflows, texts or tests). */
export const repoWideTests = (files, docsOnly = false) => [
  ...new Set([
    ...narrowScanners(
      scannerTests().filter(f =>
        WHOLE_REPO.test(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'))
      ),
      files.map(f => f.trim())
    ),
    ...listedRepoWideGuards(undefined, docsOnly),
    // GUARD-MARKS-1222: tests that carry their own marker line; like every entry below the core set, not on a docs-only PR
    ...(docsOnly ? [] : markedGuards().fast),
  ]),
];

/**
 * FLOW-OPT-1: the hand-kept list of tree-walking guards that every PR runs, whatever it changed (tests/repo-wide-guards.txt). A guard that walks a
 * directory is not found by WHOLE_REPO's content rule (#1488 was ejected from the merge queue by two of them). preflight.sh runs the same list.
 */
export const REPO_WIDE_GUARDS_FILE = 'tests/repo-wide-guards.txt';
/** The line in tests/repo-wide-guards.txt that ends the CORE entries (what a docs-only PR runs); every scanner after it runs on code PRs only. */
export const CORE_GUARDS_END = '# == every other scanner';
export function listedRepoWideGuards(
  read = () => readFileSync(new URL(`../../${REPO_WIDE_GUARDS_FILE}`, import.meta.url), 'utf8'),
  coreOnly = false
) {
  let lines = read().split('\n');
  const end = lines.findIndex(l => l.startsWith(CORE_GUARDS_END));
  if (coreOnly && end >= 0) lines = lines.slice(0, end);
  return lines.map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
}

export function select(files, grepTests, scope = loadScope(), repoWide = () => []) {
  const pre = precheck(files);
  if (pre.mode === 'full') return { mode: 'full', files: [], reason: pre.reason };
  // a docs-only PR gets the small set main ran before the full scanner list (the core entries + the narrow scanners), not every scanner
  const docsOnly = pre.code.length === 0;
  const wide = repoWide(files, docsOnly).filter(f => inUnitScope(f, scope));
  if (docsOnly)
    return {
      mode: 'related',
      files: wide,
      reason: 'docs-only',
      docsOnly: true,
      selected: wide.length,
    };
  const refs = grepTests(needles([...pre.code, ...pre.docs])).filter(f => inUnitScope(f, scope));
  if (refs.length > MAX_TESTS)
    return {
      mode: 'full',
      files: [],
      reason: `${refs.length} referencing tests`,
      selected: refs.length,
    };
  return {
    mode: 'related',
    // a changed test file outside the unit scope (e.g. tests/integration) is not a unit test either
    files: [
      ...new Set([
        ...pre.code.filter(f => !isTestFile(f) || inUnitScope(f, scope)),
        ...refs,
        ...ALWAYS_WITH.filter(a => pre.code.some(f => a.when.test(f))).map(a => a.test),
        ...wide,
      ]),
    ],
    reason: `${refs.length} referencing tests, ${wide.length} repo-wide`,
    // what the run starts from: the referencing tests plus the repo-wide guards (`vitest related` also follows the import graph, so the run can be larger)
    selected: refs.length + wide.length,
  };
}

function gitGrepTests(patterns) {
  try {
    return execFileSync('git', ['grep', '-l', '-F', '-f', '-', '--', ...TEST_GLOBS], {
      input: patterns.join('\n') + '\n',
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter(Boolean);
  } catch (e) {
    if (e.status === 1) return []; // git grep: no match
    throw e;
  }
}

function main(argv) {
  const i = argv.indexOf('--base');
  let r;
  try {
    if (i < 0 || !argv[i + 1]) throw new Error('no --base');
    const files = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', argv[i + 1], 'HEAD'],
      {
        encoding: 'utf8',
      }
    ).split('\n');
    r = select(files, gitGrepTests, loadScope(), repoWideTests);
  } catch (e) {
    r = { mode: 'full', files: [], reason: `unreadable (${e.message})` };
  }
  // `--docs-list <file>`: the `Repo guards` job gets its list on a docs-only PR, an empty file otherwise (the unit job runs them there)
  const d = argv.indexOf('--docs-list');
  if (d >= 0) writeFileSync(argv[d + 1], r.docsOnly ? r.files.map(f => `${f}\n`).join('') : '');
  // newline-separated so a path with spaces or brackets survives intact (GITHUB_OUTPUT multi-line form)
  const lines = [
    `unit_mode=${r.mode}`,
    `unit_selected=${r.selected ?? 0}`,
    `unit_shards=${shardsFor(r)}`,
    'unit_related<<UNIT_RELATED_EOF',
    ...r.files,
    'UNIT_RELATED_EOF',
  ];
  console.log(lines.join('\n'));
  console.error(`pr-unit-select: ${r.mode} (${r.reason})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main(process.argv.slice(2));
