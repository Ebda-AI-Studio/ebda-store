#!/usr/bin/env node
// `npm run cf:test -w apps/api [-- <workers-test files>]`: the workerd tests as two vitest runs (see workers-test-split.mjs).
// No file arguments = every workers-test file. Both runs always happen; the exit code is the worst of the two.
import { spawnSync } from 'node:child_process';
import { allWorkersTests } from './workers-test-lane.mjs';
import { splitRuns } from './workers-test-split.mjs';

const asked = process.argv.slice(2);
const files = asked.length ? asked : allWorkersTests();
const { parallel, alone } = splitRuns(files);
const base = ['vitest', 'run', '--config', 'vitest.workers.config.mts'];

function run(label, args, list) {
  if (!list.length) return 0;
  console.log(`\n== workers tests, ${label}: ${list.length} file(s) ==`);
  const r = spawnSync('npx', [...args, ...list], { stdio: 'inherit' });
  return r.status ?? 1;
}

const a = run('in parallel', base, parallel);
const b = run('timing files, alone, one at a time', [...base, '--no-file-parallelism'], alone);
process.exit(a || b);
