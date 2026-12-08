#!/usr/bin/env node
// The two vitest runs of `cf:test` (apps/api): every workers-test file runs in exactly ONE of them.
//   run 1 = every file except the timing files, in parallel (as before)
//   run 2 = the timing files (workers-test/timing-alone.txt), one at a time, after run 1 has ended, so a clock budget
//           measures the code and not the other test files that share the machine.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { allWorkersTests } from './workers-test-lane.mjs';

const API = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/api');

export function timingAlone(api = API) {
  return readFileSync(path.join(api, 'workers-test/timing-alone.txt'), 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
}

// files = the files asked for (empty = every workers-test file). Returns the two lists; nothing is dropped, nothing doubled.
export function splitRuns(files = allWorkersTests(), timing = timingAlone()) {
  const alone = new Set(timing);
  return {
    parallel: files.filter(f => !alone.has(f)),
    alone: files.filter(f => alone.has(f)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { parallel, alone } = splitRuns();
  console.log(JSON.stringify({ parallel: parallel.length, alone }));
}
