#!/usr/bin/env node
/**
 * Ruling CI-BUDGET-2: should THIS app's push deploy run? A cf-<app>-deploy.yml `paths:` trigger is coarse (a lockfile or
 * shared-script edit starts every app, and so does an edit to a deploy workflow itself). The first job of each deploy
 * workflow runs this on the range from the LIVE commit to the push (Ruling DEPLOY-GAP-1222) and skips the real deploy job, in seconds, when the app's deployable output
 * cannot have changed. The workflow's own `paths:` list stays the single source of what an app is built from; this
 * only refines it:
 *   - a file under `.github/` never deploys (config-only); a deploy is forced by workflow_dispatch or `[force-deploy]` in the SUBJECT of
 *     the head commit message;
 *   - `scripts/ci/deploy-guard.mjs` and `scripts/ci/workerd-smoke.*` are the deploy's own checks, not bundle inputs;
 *   - `package-lock.json` deploys the app only if a lock entry its dependency closure reaches changed;
 *   - any other file matching the app's paths deploys it. Anything unreadable fails OPEN (deploy).
 * Usage: node scripts/ci/deploy-plan.mjs --app web --event push --sha <sha>   (GITHUB_TOKEN for the apps without a /health commit)
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveCommit } from './deploy-live.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCK = 'package-lock.json';
/** Ruling CI-BUDGET-2a: `[force-deploy]` counts only in the SUBJECT (first line) of the head commit message. A squash
 * message carries every commit body, so a body mention (CI-BUDGET-2's own did) must never force a deploy. */
export const wantsForce = message => /\[force-deploy\]/.test(String(message).split('\n')[0]);

const NOT_BUNDLE_INPUTS = [/^scripts\/ci\/deploy-guard\.mjs$/, /^scripts\/ci\/workerd-smoke\./];

/** The `push.paths` globs of a workflow's text (the `- '...'` items under `paths:`), minus the workflow's own file. */
export function triggerPaths(workflowText, { includeGithub = false } = {}) {
  const lines = workflowText.split('\n');
  const start = lines.findIndex(l => /^\s{4}paths:\s*$/.test(l));
  if (start === -1) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    const m = /^\s{6}-\s+'([^']+)'/.exec(l);
    if (m) out.push(m[1]);
    else if (!/^\s*(#.*)?$/.test(l)) break;
  }
  return includeGithub ? out : out.filter(p => !p.startsWith('.github/'));
}

export function globToRegExp(glob) {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${re}$`);
}

const resolveDep = (lock, from, name) => {
  let base = from;
  for (;;) {
    const key = `${base}/node_modules/${name}`.replace(/^\//, '');
    if (lock.packages[key]) return key;
    if (!base) return null;
    const i = base.lastIndexOf('/node_modules/');
    base = i === -1 ? '' : base.slice(0, i);
  }
};

/** Every lock entry reachable from the roots (workspace keys), following links and the four dependency kinds. */
export function lockClosure(lock, roots) {
  const seen = new Set();
  const todo = [...roots];
  while (todo.length) {
    const key = todo.pop();
    if (seen.has(key) || !lock.packages[key]) continue;
    seen.add(key);
    const e = lock.packages[key];
    if (e.link && e.resolved) todo.push(e.resolved);
    const deps = {
      ...e.dependencies,
      ...e.optionalDependencies,
      ...e.peerDependencies,
      ...(key.includes('node_modules') ? {} : e.devDependencies),
    };
    for (const name of Object.keys(deps)) {
      const dep = resolveDep(lock, key, name);
      if (dep) todo.push(dep);
    }
  }
  return seen;
}

/** Whether a lockfile change can alter this app: a changed entry inside its dependency closure (before or after). */
export function lockAffects(before, after, appPaths) {
  const roots = k =>
    !k.includes('node_modules') && k && appPaths.some(r => r.test(`${k}/package.json`));
  const keys = new Set([...Object.keys(before.packages), ...Object.keys(after.packages)]);
  const changed = [...keys].filter(
    k => JSON.stringify(before.packages[k]) !== JSON.stringify(after.packages[k])
  );
  if (changed.length === 0) return null;
  const closure = new Set([
    ...lockClosure(before, Object.keys(before.packages).filter(roots)),
    ...lockClosure(after, Object.keys(after.packages).filter(roots)),
  ]);
  return changed.find(k => closure.has(k)) ?? null;
}

/**
 * @param {{ paths: string[], files: string[], force?: boolean, readLocks?: () => ({before:any, after:any}) }} a
 * @returns {{ deploy: boolean, reason: string }}
 */
export function planDeploy({ paths, files, force = false, readLocks }) {
  if (force) return { deploy: true, reason: 'forced (workflow_dispatch or [force-deploy])' };
  const res = paths.map(globToRegExp);
  const hit = [];
  let lockChanged = false;
  for (const f of files.filter(Boolean)) {
    if (f.startsWith('.github/')) continue;
    if (NOT_BUNDLE_INPUTS.some(r => r.test(f))) continue;
    if (!res.some(r => r.test(f))) continue;
    if (f === LOCK) lockChanged = true;
    else hit.push(f);
  }
  if (hit.length > 0) {
    return {
      deploy: true,
      reason: `changed: ${hit.slice(0, 5).join(', ')}${hit.length > 5 ? ' ...' : ''}`,
    };
  }
  if (lockChanged) {
    try {
      const { before, after } = readLocks();
      const entry = lockAffects(before, after, res);
      if (entry)
        return {
          deploy: true,
          reason: `package-lock.json changed ${entry}, which this app depends on`,
        };
      return {
        deploy: false,
        reason: 'package-lock.json changed only entries this app does not depend on',
      };
    } catch (e) {
      return {
        deploy: true,
        reason: `package-lock.json diff unreadable (${e.message}); deploying to be safe`,
      };
    }
  }
  return {
    deploy: false,
    reason: 'no file this app is built from changed (workflow/config-only or other apps)',
  };
}

export const git = (...args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

/** Make sure git knows a commit: the live one can be NEWER than this checkout (a re-run of an old push). Throws when it cannot be had. */
export function ensureCommit(sha, run = git) {
  try {
    run('cat-file', '-e', `${sha}^{commit}`);
  } catch {
    run('fetch', '--no-tags', '--filter=blob:none', 'origin', sha);
  }
}

/** Is `a` the same commit as `b`, or an ancestor of it? Throws when git cannot answer (an unknown commit), never guesses. */
export function isAncestor(a, b, run = git) {
  try {
    run('merge-base', '--is-ancestor', a, b);
    return true;
  } catch (e) {
    if (e.status === 1) return false;
    throw e;
  }
}

/** Does `app` differ between two commits? Ignores [force-deploy]. Anything unreadable = deploy. */
export function planRange({ app, before, sha }, run = git) {
  try {
    const paths = triggerPaths(
      readFileSync(path.join(ROOT, '.github/workflows', `cf-${app}-deploy.yml`), 'utf8')
    );
    return planDeploy({
      paths,
      files: run('diff', '--name-only', '--no-renames', before, sha).split('\n'),
      readLocks: () => ({
        before: JSON.parse(run('show', `${before}:${LOCK}`)),
        after: JSON.parse(run('show', `${sha}:${LOCK}`)),
      }),
    });
  } catch (e) {
    return {
      deploy: true,
      reason: `could not compute the changed files (${e.message}); deploying to be safe`,
    };
  }
}

/**
 * Ruling DEPLOY-GAP-1222: the verdict for one app and one push, compared from the commit the app SERVES, not from the push's own `before`.
 * GitHub keeps one waiting run per deploy group: when push B replaces the waiting run of push A, only B's run is left, and a diff of B alone
 * said "nothing changed" while A never went live (#1582). An unknown live commit, or one off this history, deploys.
 */
export async function computePlan({ app, event, sha }, deps = {}) {
  const run = deps.git ?? git;
  try {
    const forced = planDeploy({ paths: [], files: [], force: true });
    if (event === 'workflow_dispatch') return forced;
    const force = wantsForce(run('log', '-1', '--format=%B', sha));
    const live = await (deps.liveCommit ?? liveCommit)(app);
    if (!live.commit)
      return { deploy: true, reason: `live commit unknown (${live.detail}); deploying to be safe` };
    ensureCommit(live.commit, run);
    const from = `live is ${live.commit.slice(0, 10)}`;
    // [force-deploy] may ship the live commit again, never an older one (a re-run of an old push)
    if (isAncestor(sha, live.commit, run) && !(force && sha === live.commit))
      return { deploy: false, reason: `${from}, which already contains this commit` };
    if (force) return forced;
    if (!isAncestor(live.commit, sha, run))
      return { deploy: true, reason: `${from}, not on this history; deploying to be safe` };
    const r = planRange({ app, before: live.commit, sha }, run);
    return { ...r, reason: `${from}; ${r.reason}` };
  } catch (e) {
    return {
      deploy: true,
      reason: `could not compare with the live commit (${e.message}); deploying to be safe`,
    };
  }
}

async function main(argv) {
  const arg = n => argv[argv.indexOf(`--${n}`) + 1];
  const app = arg('app');
  const result = await computePlan({ app, event: arg('event'), sha: arg('sha') || 'HEAD' });
  const line = `${result.deploy ? 'DEPLOY' : 'SKIP'} ${app}: ${result.reason}`;
  console.log(line);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${result.deploy}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
