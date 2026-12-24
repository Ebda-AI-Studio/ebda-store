#!/usr/bin/env node
// Flake detector (retro-1222 item 3). Wrap a vitest command:
//   node scripts/ci/flake-retry.mjs -- npx vitest run <paths> --reporter=verbose --retry=0
// It runs the command once. When that fails it re-runs ONLY the failed test files, once, with --retry=0. A file that
// fails then passes on the same head is a flake: a ledger line (test file, sha, date) goes to the step summary and a
// `::warning::`. The exit code stays the FIRST run's code (observe only: no retry ever masks a red), unless
// --pass-on-retry is given, which the merge queue uses so one flake never ejects a batch twice.
// A test with 2 or more ledger events is added to scripts/ci/flake-quarantine.json (owner + expiry) by a human or the
// weekly sweep; this script only records.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Failed test files from a vitest `--reporter=json` document. */
export function failedFiles(report, root = process.cwd()) {
  const out = new Set();
  for (const r of report?.testResults ?? []) {
    const failed = r.status === 'failed' || (r.assertionResults ?? []).some(a => a.status === 'failed');
    if (failed && r.name) out.add(path.relative(root, r.name));
  }
  return [...out].sort();
}

/** What the wrapper does after the first run. */
export function decide({ firstCode, retryCode, passOnRetry }) {
  if (firstCode === 0) return { flaky: false, exit: 0 };
  if (retryCode === 0) return { flaky: true, exit: passOnRetry ? 0 : firstCode };
  return { flaky: false, exit: firstCode };
}

export function ledgerLine(file, sha, now = new Date()) {
  return JSON.stringify({ file, sha, date: now.toISOString().slice(0, 10) });
}

function main(argv) {
  const sep = argv.indexOf('--');
  const flags = sep === -1 ? [] : argv.slice(0, sep);
  const cmd = sep === -1 ? argv : argv.slice(sep + 1);
  if (cmd.length === 0) {
    console.error('usage: flake-retry.mjs [--pass-on-retry] -- <vitest command>');
    return 2;
  }
  const passOnRetry = flags.includes('--pass-on-retry');
  const dir = mkdtempSync(path.join(tmpdir(), 'flake-'));
  // a command that already writes a JSON report (changed-tests-ran reads it) keeps it; otherwise the wrapper adds its own
  const own = cmd.find(a => a.startsWith('--outputFile.json='));
  const json = own ? own.slice('--outputFile.json='.length) : path.join(dir, 'first.json');
  try {
    const first = spawnSync(cmd[0], own ? cmd.slice(1) : [...cmd.slice(1), '--reporter=json', `--outputFile.json=${json}`], {
      stdio: 'inherit',
    });
    if (first.status === 0) return 0;
    let files = [];
    try {
      files = failedFiles(JSON.parse(readFileSync(json, 'utf8')));
    } catch {
      return first.status ?? 1; // no readable report: nothing to retry, keep the red
    }
    if (files.length === 0) return first.status ?? 1;
    // keep --config/-c from the first command so aliases and setup match; never --shard or `related`
    const cfg = cmd.findIndex(a => a === '--config' || a === '-c');
    const cfgArgs = cfg === -1 ? [] : [cmd[cfg], cmd[cfg + 1]];
    console.log(`::group::flake check: re-running ${files.length} failed file(s) once`);
    const retry = spawnSync('npx', ['vitest', 'run', ...files, ...cfgArgs, '--retry=0', '--reporter=verbose'], {
      stdio: 'inherit',
    });
    console.log('::endgroup::');
    const d = decide({ firstCode: first.status ?? 1, retryCode: retry.status ?? 1, passOnRetry });
    if (d.flaky) {
      const sha = process.env.GITHUB_SHA ?? 'local';
      const lines = files.map(f => ledgerLine(f, sha)).join('\n');
      console.log(`::warning title=flaky test (failed, then passed on the same head)::${files.join(', ')}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### flake ledger\n\`\`\`\n${lines}\n\`\`\`\n`);
    }
    return d.exit;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
