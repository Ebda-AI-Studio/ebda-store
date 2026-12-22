#!/usr/bin/env node
/**
 * Ruling DEPLOY-ORDER-1: each Worker has its own deploy workflow, so a push that changes two of them deploys both in
 * parallel with no order (store#1191: the API enforced staff 2FA at 12:55:00Z, the accounts enrolment page went live
 * at 12:56:39Z). `needs:` does not cross workflows, so the dependent workflow runs this as an `order` job before its
 * deploy job. The pairs live in scripts/ci/deploy-order.json ("X deploys after Y").
 *
 * It polls the predecessor's /health until the commit it serves holds every predecessor change in this sha: the commit is this sha or a
 * descendant of it, or nothing the predecessor is built from differs between the two (deploy-plan.mjs planRange, which reads the
 * predecessor's `push.paths`, the one definition). So it also waits for a predecessor change of an EARLIER push that never went live
 * (Ruling DEPLOY-GAP-1222), and it does not wait at all when the predecessor is up to date. If that does not happen inside the window the
 * job fails with a clear error; it never lets the dependent deploy out of order silently. workflow_dispatch never waits: a person chose it.
 * Usage: node scripts/ci/deploy-order.mjs --app api --event push --sha <sha> [--window 1080] [--interval 10]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureCommit, isAncestor, planRange } from './deploy-plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function loadOrder(file = path.join(ROOT, 'scripts/ci/deploy-order.json')) {
  const { _doc, ...table } = JSON.parse(readFileSync(file, 'utf8'));
  return table;
}

/** What `after` still lacks of `sha` while it serves `live`: null = nothing. An unreadable history counts as lacking (never a silent pass). */
export function missing({ after, live, sha }, deps = {}) {
  try {
    (deps.ensureCommit ?? ensureCommit)(live);
    if ((deps.isAncestor ?? isAncestor)(sha, live)) return null;
    const r = (deps.planRange ?? planRange)({ app: after, before: live, sha });
    return r.deploy ? r.reason : null;
  } catch (e) {
    return `history unreadable (${e.message})`;
  }
}

/** Poll `probe` until the predecessor lacks nothing of `sha`. Returns { ok, detail }. Never throws. */
export async function waitForPredecessor({ after, probe, sha, windowMs, intervalMs }, deps) {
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
      else if (typeof body.commit === 'string' && /^[0-9a-f]{40}$/.test(body.commit)) {
        const lacks = deps.missing({ after, live: body.commit, sha });
        if (lacks === null)
          return {
            ok: true,
            detail: `${probe} serves ${body.commit}, with every ${after} change of ${sha}`,
          };
        detail = `${probe} serves ${body.commit}, which lacks ${after} changes of ${sha} (${lacks})`;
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
  missing,
  async fetchHealth(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return { status: res.status, body: await res.text() };
  },
});

async function main(argv) {
  const arg = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
  const app = arg('app');
  const sha = arg('sha') || 'HEAD';
  if (arg('event') === 'workflow_dispatch') {
    console.log(`ORDER ${app}: started by hand; not waiting`);
    return 0;
  }
  for (const w of loadOrder()[app] ?? []) {
    const r = await waitForPredecessor(
      {
        ...w,
        sha,
        windowMs: Number(arg('window', 1080)) * 1000,
        intervalMs: Number(arg('interval', 10)) * 1000,
      },
      realDeps()
    );
    if (!r.ok) {
      console.log(
        `::error::${app} deploy refused: ${w.after} did not catch up with ${sha} in time (${r.detail}). ` +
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
