#!/usr/bin/env node
// Regenerate (or --check) every generated file listed in scripts/ci/generated-files.json (retro-1222 item 9).
//   npm run gen:all            rewrite every output; use it to resolve a rebase conflict in a generated file
//   npm run gen:all -- --check exit 1 when any output is stale
// Commands come from the JSON as argv arrays and run without a shell.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const list = JSON.parse(readFileSync(path.join(ROOT, 'scripts/ci/generated-files.json'), 'utf8'));
const check = process.argv.includes('--check');

let failed = 0;
for (const g of list.generators) {
  const [cmd, ...args] = check ? g.check : g.regenerate;
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  const ok = res.status === 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${g.id} (${check ? 'check' : 'regenerate'})`);
  if (!ok) failed += 1;
}
if (failed > 0) {
  console.error(
    `${failed} generator(s) failed${check ? ': run `npm run gen:all` and commit the result' : ''}`
  );
  process.exit(1);
}
