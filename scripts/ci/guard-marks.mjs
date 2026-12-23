#!/usr/bin/env node
/**
 * GUARD-MARKS-1222: a repo-scanning test names itself a repo-wide guard with one line of its own, so no PR has to edit a shared list
 * (tests/repo-wide-guards.txt made every other branch collide). The entries already in that file and in tests/repo-wide-slow.txt still count.
 *   `// @repo-wide-guard`                 every code PR runs it
 *   `// @repo-wide-slow <seconds> s: why` too slow for every PR; the merge queue runs it
 * Node builtins only (pr-unit-select.mjs loads this before any npm ci). CLI: node scripts/ci/guard-marks.mjs fast|slow
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FAST = /^\/\/ @repo-wide-guard[ \t]*\r?$/m;
const SLOW = /^\/\/ @repo-wide-slow[ \t]+[\d.]+[ \t]*s\b/m;

export const readMark = src => ({ fast: FAST.test(src), slow: SLOW.test(src) });

/** Every test file with a marker, sorted. `--untracked`: a test written a minute ago counts before it is committed. */
export function markedGuards(root = ROOT) {
  let files = [];
  try {
    files = execFileSync(
      'git',
      ['grep', '-l', '-z', '--untracked', '-E', '^// @repo-wide-(guard|slow)', '--', '*.test.*'],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    )
      .split('\0')
      .filter(Boolean)
      .sort();
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  const marks = files.map(f => [f, readMark(readFileSync(join(root, f), 'utf8'))]);
  return {
    fast: marks.filter(([, m]) => m.fast).map(([f]) => f),
    slow: marks.filter(([, m]) => m.slow).map(([f]) => f),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const kind = process.argv[2] === 'slow' ? 'slow' : 'fast';
  for (const f of markedGuards()[kind]) console.log(f);
}
