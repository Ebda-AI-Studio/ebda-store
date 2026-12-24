/**
 * Ruling DEPLOY-GAP-1222: which commit does an app serve RIGHT NOW? deploy-plan.mjs, deploy-order.mjs and deploy-gap.mjs compare from it.
 *   - the five Workers with a public /health report it themselves;
 *   - the static sites do not: for them it is the head of the newest main run of cf-<app>-deploy.yml whose `deploy` job succeeded
 *     (a run that skipped its deploy job is green too, and shipped nothing). The deploy's own rollback fails that job, so it is seen;
 *     a rollback by hand is NOT: the site then serves an older build than this says.
 * Read-only: public GETs and the Actions API. It never throws: "unknown" is `{ commit: null, detail }`, and the caller decides.
 */
export const HEALTH = {
  api: 'https://api.ebda.app/health',
  web: 'https://ebda-deploy-probe.ebda.app/health',
  admin: 'https://store.ebda.app/health',
  accounts: 'https://accounts.ebda.app/health',
  orders: 'https://orders.ebda.app/health',
};
const SHA = /^[0-9a-f]{40}$/;
const REPO = process.env.GITHUB_REPOSITORY || 'Ebda-AI-Studio/ebda-store';

/** One GitHub API read. A non-2xx answer throws. */
async function githubApi(path) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
  return res.json();
}

async function fetchHealth(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  return { status: res.status, body: await res.text() };
}

/** The newest main runs of an app's deploy workflow, newest first. */
export const deployRuns = async (app, api = githubApi) =>
  (await api(`actions/workflows/cf-${app}-deploy.yml/runs?branch=main&per_page=30`)).workflow_runs;

/** The `deploy` job of one run, or null when the run has none. */
const deployJob = async (runId, api = githubApi) =>
  (await api(`actions/runs/${runId}/jobs?per_page=100`)).jobs.find(j => j.name === 'deploy') ??
  null;

/** Three tries, so one lost request is not "unknown". @returns {Promise<{ commit: string | null, detail: string }>} */
export async function liveCommit(app, deps = {}) {
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  let live = await readLive(app, deps);
  for (let i = 0; i < 2 && !live.commit; i++) {
    await sleep(5_000);
    live = await readLive(app, deps);
  }
  return live;
}

async function readLive(app, deps) {
  const health = deps.fetchHealth ?? fetchHealth;
  const api = deps.api ?? githubApi;
  try {
    if (HEALTH[app]) {
      const res = await health(HEALTH[app]);
      const commit = res.status === 200 ? JSON.parse(res.body).commit : undefined;
      if (SHA.test(commit ?? '')) return { commit, detail: `${HEALTH[app]} serves it` };
      return { commit: null, detail: `${HEALTH[app]} answered ${res.status} without a commit` };
    }
    for (const run of await deployRuns(app, api)) {
      if (run.status !== 'completed') continue;
      if ((await deployJob(run.id, api))?.conclusion === 'success')
        return {
          commit: run.head_sha,
          detail: `last successful deploy, run ${run.id}; the site is not asked, so a rollback by hand is not seen`,
        };
    }
    return { commit: null, detail: 'no successful deploy in the last 30 runs' };
  } catch (e) {
    return { commit: null, detail: e.message };
  }
}
