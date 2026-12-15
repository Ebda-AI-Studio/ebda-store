#!/usr/bin/env node
/**
 * Ruling DEPLOY-ORDER-1: each Worker has its own deploy workflow, so a push that changes two of them deploys both in
 * parallel with no order (store#1191: the API enforced staff 2FA at 12:55:00Z, the accounts enrolment page went live
 * at 12:56:39Z). `needs:` does not cross workflows, so the dependent workflow runs this as an `order` job before its
 * deploy job. The pairs live in scripts/ci/deploy-order.json ("X deploys after Y").
 *
 * For one push it (a) decides whether the predecessor's own deploy workflow will deploy: the predecessor's `push.paths`
 * filter (read from its workflow file, the one definition) AND its deploy-plan verdict; (b) if so, polls the
 * predecessor's /health until the commit it serves is this sha or a descendant of it (a newer push may already have
 * superseded this one); (c) fails the job, with a clear error, if that does not happen inside the window. It never
 * lets the dependent deploy out of order silently. workflow_dispatch has no sibling deploy, so it never waits.
 * Usage: node scripts/ci/deploy-order.mjs --app api --event push --before <sha> --sha <sha> [--window 1080] [--interval 10]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computePlan, git, globToRegExp, triggerPaths } from './deploy-plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function loadOrder(file = path.join(ROOT, 'scripts/ci/deploy-order.json')) {
  const { _doc, ...table } = JSON.parse(readFileSync(file, 'utf8'));
  return table;
}

/** Predecessors of `app` whose deploy workflow this push will actually run to a deploy. */
export function predecessorsToWaitFor({ app, event, before, sha }, deps = {}) {
  const table = deps.table ?? loadOrder();
  const workflowText =
    deps.workflowText ??
    (a => readFileSync(path.join(ROOT, '.github/workflows', `cf-${a}-deploy.yml`), 'utf8'));
  const plan = deps.computePlan ?? computePlan;
  const changed =
    deps.changedFiles ??
    (() =>
      before && !/^0+$/.test(before) ? git('diff', '--name-only', before, sha).split('\n') : null);
  if (event === 'workflow_dispatch') return [];
  const files = changed();
  const out = [];
  for (const dep of table[app] ?? []) {
    // GitHub starts the predecessor workflow only when a changed file matches its full `paths:` list (workflow file included).
    const res = triggerPaths(workflowText(dep.after), { includeGithub: true }).map(globToRegExp);
    if (res.length === 0) throw new Error(`cf-${dep.after}-deploy.yml has no push.paths list`);
    const triggered = files === null ? true : files.some(f => f && res.some(r => r.test(f)));
    if (!triggered) continue;
    const verdict = plan({ app: dep.after, event, before, sha });
    if (verdict.deploy) out.push({ ...dep, reason: verdict.reason });
  }
  return out;
}

/** Poll `probe` until its commit is `sha` or a descendant. Returns { ok, detail }. Never throws. */
export async function waitForCommit({ probe, sha, windowMs, intervalMs }, deps) {
  const deadline = deps.now() + windowMs;
  let detail = 'no answer yet';
  for (;;) {
    try {
      const res = await deps.fetchHealth(probe);
      let body = null;
      try {
        body = JSON.parse(res.body);
      } catch {}
      if (res.status !== 200 || body?.status !== 'ok')
        detail = `${probe} status=${res.status} body.status=${JSON.stringify(body?.status)}`;
      else if (body.commit === sha) return { ok: true, detail: `${probe} serves ${sha}` };
      else if (typeof body.commit === 'string' && /^[0-9a-f]{40}$/.test(body.commit)) {
        if (await deps.isDescendant(sha, body.commit))
          return { ok: true, detail: `${probe} serves ${body.commit}, a descendant of ${sha}` };
        detail = `${probe} serves ${body.commit}, want ${sha}`;
      } else detail = `${probe} serves commit=${JSON.stringify(body.commit)}, want ${sha}`;
    } catch (err) {
      detail = `${probe} unreachable (${err.message})`;
    }
    deps.log(detail);
    if (deps.now() + intervalMs > deadline) return { ok: false, detail };
    await deps.sleep(intervalMs);
  }
}

const realDeps = () => ({
  now: () => Date.now(),
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  log: m => console.log(m),
  async fetchHealth(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return { status: res.status, body: await res.text() };
  },
  async isDescendant(sha, live) {
    try {
      try {
        git('cat-file', '-e', `${live}^{commit}`);
      } catch {
        git('fetch', '--no-tags', '--filter=blob:none', 'origin', live);
      }
      git('merge-base', '--is-ancestor', sha, live);
      return true;
    } catch {
      return false;
    }
  },
});

async function main(argv) {
  const arg = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
  const app = arg('app');
  const sha = arg('sha') || 'HEAD';
  const waits = predecessorsToWaitFor({ app, event: arg('event'), before: arg('before'), sha });
  if (waits.length === 0) {
    console.log(`ORDER ${app}: no predecessor deploys with this push; not waiting`);
    return 0;
  }
  const deps = realDeps();
  for (const w of waits) {
    console.log(`ORDER ${app}: waiting for ${w.after} (${w.reason}) to serve ${sha}`);
    const r = await waitForCommit(
      {
        probe: w.probe,
        sha,
        windowMs: Number(arg('window', 1080)) * 1000,
        intervalMs: Number(arg('interval', 10)) * 1000,
      },
      deps
    );
    if (!r.ok) {
      console.log(
        `::error::${app} deploy refused: ${w.after} did not go live on ${sha} in time (${r.detail}). ` +
          `Deploying ${app} first would ship it ahead of ${w.after}. Fix or re-run the ${w.after} deploy, then re-run this one.`
      );
      return 1;
    }
    console.log(`ORDER ${app}: ${r.detail}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => {
      console.log(`::error::${err.message}`);
      process.exit(1);
    }
  );
