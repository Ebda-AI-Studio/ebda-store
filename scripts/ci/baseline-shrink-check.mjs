#!/usr/bin/env node
// Ruling RATCHET-ADDONLY-1: the nightly baseline-shrink job may only REMOVE ratchet entries.
//   node scripts/ci/baseline-shrink-check.mjs            checks the working tree against HEAD
// Exit 1 when any changed file is not a known ratchet baseline, or when any baseline GREW (an array gained an element, an object gained a
// key, a number went up, any other value changed). Exit 0 otherwise (also when nothing changed).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Every file the shrink job is allowed to touch. */
export const BASELINE_FILES = [
  /^\.pr-quality-baseline\.json$/,
  /^capabilities\/baselines\/[a-z-]+\.json$/,
  /^apps\/api\/src\/smart-layer\/coverage-baseline\.json$/,
  /^tests\/unit\/admin-design-tokens\.baseline\.json$/,
  /^tests\/unit\/prisma-sites-baseline\.json$/,
  /^(?:apps|packages)\/[a-z-]+\/eslint-suppressions\.json$/,
];

/** Human-readable reasons `next` is not a shrink of `prev` (empty = it only lost entries). */
export function growth(prev, next, path = '$') {
  if (Array.isArray(prev) && Array.isArray(next)) {
    const had = new Set(prev.map(x => JSON.stringify(x)));
    return next
      .filter(x => !had.has(JSON.stringify(x)))
      .map(x => `${path}: new element ${JSON.stringify(x)}`);
  }
  if (
    prev &&
    next &&
    typeof prev === 'object' &&
    typeof next === 'object' &&
    !Array.isArray(prev) &&
    !Array.isArray(next)
  ) {
    return Object.keys(next).flatMap(k =>
      k in prev ? growth(prev[k], next[k], `${path}.${k}`) : [`${path}.${k}: new key`]
    );
  }
  if (typeof prev === 'number' && typeof next === 'number')
    return next > prev ? [`${path}: ${prev} -> ${next}`] : [];
  return prev === next
    ? []
    : [`${path}: changed ${JSON.stringify(prev)} -> ${JSON.stringify(next)}`];
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export function check(changed, readHead, readWork) {
  const problems = [];
  for (const f of changed) {
    if (!BASELINE_FILES.some(re => re.test(f))) {
      problems.push(`${f}: not a ratchet baseline, the shrink job must not change it`);
      continue;
    }
    let prev;
    try {
      prev = JSON.parse(readHead(f));
    } catch {
      problems.push(
        `${f}: new or unreadable at HEAD (a baseline may not be created by the shrink job)`
      );
      continue;
    }
    for (const g of growth(prev, JSON.parse(readWork(f)))) problems.push(`${f} ${g}`);
  }
  return problems;
}

function main() {
  const changed = git('status', '--porcelain', '--untracked-files=all')
    .split('\n')
    .filter(Boolean)
    .map(l => l.slice(3));
  const problems = check(
    changed,
    f => git('show', `HEAD:${f}`),
    f => readFileSync(f, 'utf8')
  );
  for (const p of problems) console.error(`baseline-shrink-check: ${p}`);
  if (problems.length) process.exit(1);
  console.log(`baseline-shrink-check: ok (${changed.length} file(s) changed, none grew)`);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
