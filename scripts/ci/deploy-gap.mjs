#!/usr/bin/env node
/**
 * Ruling DEPLOY-GAP-1222: does every app serve every merged change to it? Runs on a schedule (.github/workflows/cf-deploy-gap.yml).
 * For each cf-<app>-deploy.yml it compares the live commit (deploy-live.mjs) with main. An app that lacks a change is a GAP unless a deploy
 * run that carries the change is waiting or running. Exit 1 on any gap: the workflow's notifier then alerts.
 *
 * It only reads. It never starts a deploy: GitHub does not record who cancelled a run, so "stopped on purpose" cannot be told from "lost".
 * Usage: node scripts/ci/deploy-gap.mjs --sha <main tip>      env GITHUB_TOKEN (actions: read)
 */
import { appendFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployRuns, liveCommit } from './deploy-live.mjs';
import { ensureCommit, isAncestor, planRange } from './deploy-plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A run still open after this long is itself the problem: the app counts as a gap. */
const STUCK_MS = 3 * 60 * 60 * 1000;

/** Every app with a deploy workflow. */
export const deployApps = () =>
  readdirSync(path.join(ROOT, '.github/workflows'))
    .map(f => /^cf-(.+)-deploy\.yml$/.exec(f)?.[1])
    .filter(Boolean);

/** @returns {Promise<{ app: string, state: 'ok'|'deploying'|'gap', detail: string }>} */
export async function checkApp({ app, sha }, deps) {
  const live = await deps.liveCommit(app);
  if (!live.commit) return { app, state: 'gap', detail: `live commit unknown (${live.detail})` };
  deps.ensureCommit(live.commit);
  // the source is part of a green line too: for a static site it is a run, not the site itself
  const source = `[${live.detail}]`;
  if (deps.isAncestor(sha, live.commit))
    return { app, state: 'ok', detail: `live has main ${source}` };
  const onMain = deps.isAncestor(live.commit, sha);
  const plan = deps.planRange({ app, before: live.commit, sha });
  if (onMain && !plan.deploy) return { app, state: 'ok', detail: `${plan.reason} ${source}` };

  const lacks = onMain
    ? `live ${live.commit.slice(0, 10)} lacks a merged change (${plan.reason})`
    : `live ${live.commit.slice(0, 10)} is not on main`;
  const runs = await deps.deployRuns(app);
  // Only a run whose own commit has everything main has for this app closes the gap: a re-run of an old commit does not.
  // Main can move while this check waits for a runner, so a run of a commit after `sha` has it too.
  const complete = r => {
    deps.ensureCommit(r.head_sha);
    return (
      deps.isAncestor(sha, r.head_sha) || !deps.planRange({ app, before: r.head_sha, sha }).deploy
    );
  };
  const open = runs.filter(r => r.status !== 'completed');
  const closing = open.filter(complete);
  // a re-run keeps created_at and gets a new run_started_at
  const fresh = closing.find(
    r => deps.now() - Date.parse(r.run_started_at ?? r.created_at) <= STUCK_MS
  );
  if (fresh)
    return { app, state: 'deploying', detail: `${lacks}; run ${fresh.id} is ${fresh.status}` };
  let history = 'no deploy run found';
  if (closing[0]) history = `run ${closing[0].id} has been open for over 3 hours`;
  else if (open[0])
    history = `run ${open[0].id} is open but deploys ${open[0].head_sha.slice(0, 10)}, which lacks the change too`;
  else if (runs[0]) history = `the last deploy run ${runs[0].id} ended ${runs[0].conclusion}`;
  return {
    app,
    state: 'gap',
    detail: `${lacks}; ${history}. If nobody stopped it or rolled it back on purpose: gh workflow run cf-${app}-deploy.yml --ref main`,
  };
}

/** Check every app. One that cannot be checked is a gap, never green. @returns {Promise<{ results: object[], ok: boolean }>} */
export async function checkAll({ sha }, deps) {
  const results = [];
  for (const app of deps.apps) {
    try {
      results.push(await checkApp({ app, sha }, deps));
    } catch (e) {
      results.push({ app, state: 'gap', detail: `could not be checked (${e.message})` });
    }
  }
  return { results, ok: results.every(r => r.state !== 'gap') };
}

async function main(argv) {
  const sha = argv[argv.indexOf('--sha') + 1];
  if (!argv.includes('--sha') || !/^[0-9a-f]{40}$/.test(sha ?? ''))
    throw new Error('--sha <40 characters> is required');
  const deps = {
    apps: deployApps(),
    now: Date.now,
    liveCommit,
    ensureCommit,
    isAncestor,
    planRange,
    deployRuns,
  };
  const { results, ok } = await checkAll({ sha }, deps);
  for (const r of results) {
    const line = `${r.state.toUpperCase()} ${r.app}: ${r.detail}`;
    console.log(r.state === 'gap' ? `::error::${line}` : line);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  }
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => {
      console.log(`::error::${err.message}`);
      process.exit(1);
    }
  );
