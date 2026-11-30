/**
 * CI-LEAN-1: the ONE definition of "what the full unit job runs", derived (never copied) from its sources of truth:
 *   - ROOTS: the path arguments of the full lane's `npx vitest run ...` step in ci.yml (job test-unit-shard);
 *   - EXCLUDE: the `test.exclude` globs of vitest.config.ts (the same file `vitest` reads in that job).
 * The PR related run (scripts/ci/pr-unit-select.mjs + scripts/ci/vitest.pr-related.config.ts) may only run test files inside this scope, so it
 * can never pull in tests/integration (needs a database service) or anything else the full unit job does not run.
 * Node builtins only (the `changes` job runs this before any npm ci).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Path arguments of `npx vitest run <paths> --shard=...` inside the job `jobId` of a workflow text. */
export function unitRoots(ciText, jobId = 'test-unit-shard') {
  const start = ciText.search(new RegExp(`^  ${jobId}:\\s*$`, 'm'));
  if (start < 0) throw new Error(`job ${jobId} not found in ci.yml`);
  const rest = ciText.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  const job = next < 0 ? rest : rest.slice(0, next);
  const m = job.match(/^\s*run:\s*npx vitest run ([^\n]+)$/m);
  if (!m) throw new Error(`no "npx vitest run" step in job ${jobId}`);
  // path arguments end at the first flag; anything templated (`${{ ... }}`, `$VAR`) is never a root
  const tokens = m[1].split(/\s+/).filter(Boolean);
  const cut = tokens.findIndex(t => t.startsWith('--'));
  const roots = (cut < 0 ? tokens : tokens.slice(0, cut)).filter(t => !/[{}$]/.test(t));
  if (roots.length === 0) throw new Error(`no path roots in job ${jobId}`);
  return roots;
}

/** String literals of `exclude: [...]` in vitest.config.ts (comments stripped). */
export function configExcludes(configText) {
  const m = configText.match(/exclude:\s*\[([\s\S]*?)\n\s*\],/);
  if (!m) throw new Error('no test.exclude array in vitest.config.ts');
  const body = m[1].replace(/\/\/[^\n]*/g, '');
  const out = [...body.matchAll(/'([^']+)'/g)].map(x => x[1]);
  if (out.length === 0) throw new Error('empty test.exclude in vitest.config.ts');
  return out;
}

/** Minimal glob -> RegExp: `**` (any depth), `*` (one segment), `{a,b}`; everything else literal. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',') re += '|';
    else re += c.replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function loadScope(repo = REPO) {
  const roots = unitRoots(readFileSync(path.join(repo, '.github/workflows/ci.yml'), 'utf8'));
  const excludes = configExcludes(readFileSync(path.join(repo, 'vitest.config.ts'), 'utf8'));
  return { roots, excludes };
}

/** Is this repo-relative test file one the full unit job would run? */
export function inUnitScope(file, scope) {
  const f = file.replace(/^\.\//, '');
  const underRoot = scope.roots.some(r => f === r || f.startsWith(r.replace(/\/$/, '') + '/'));
  if (!underRoot) return false;
  return !scope.excludes.some(g => globToRegExp(g).test(f));
}

/** The vitest `include` globs for the related run: the base include pattern, narrowed to each root. */
export function includeGlobs(scope) {
  return scope.roots.map(r => `${r.replace(/\/$/, '')}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}`);
}
