// Does each app serve every merged change to it? Ruling DEPLOY-GAP-1222 asks that in GitHub Actions, whose schedule is late or
// dropped; this asks it again from Cloudflare's own cron. It only reads, without a key, and never starts a deploy.
import type { AlertEnv, SendFetch } from './alert';
import { deliver, tell, type Delivery, type WatchStore } from './backup-watch';
import { NOT_COMPARED, touchesApp, WATCHED_APPS } from './deploy-paths';

const HOUR = 3_600_000;
const EVERY_MS = 29 * 60_000; // every sixth tick, less its jitter
/** Behind this long, with no deploy landing, before it is said. A minute short, so a late tick does not add half an hour. */
const BEHIND_MS = 3 * HOUR - 60_000;
/** Rounds are 30 minutes apart: the third failure in a row is the first to pass this, and the third good round ends it. */
const READ_MS = 55 * 60_000;
const TIMEOUT_MS = 10_000;
/** GitHub's compare lists at most this many files: at the limit the app's own files may be among those left out. */
const FILE_LIMIT = 300;
const SHA = /^[0-9a-f]{40}$/;

/** What the Durable Object remembers about one app that is behind (store.ts). */
interface Behind {
  since: number;
  told: boolean;
}
interface DeployStore extends WatchStore {
  deployBehind(app: string, live: string, now: number): Behind | Promise<Behind>;
  deployRow(app: string): Behind | null | Promise<Behind | null>;
  deployTold(app: string, now: number): void | Promise<void>;
  deployCaughtUp(app: string): void | Promise<void>;
  noteGithub(failure: string | null): void | Promise<void>;
}

interface Comparison {
  status: string;
  listed: number;
  files: string[];
  prs: string[];
  more: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter(isRecord) : [];
const reason = (err: unknown): string =>
  !(err instanceof Error) ? 'error' : err.name === 'Error' ? err.message : err.name;
const stamp = (at: number): string =>
  `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

async function read(ask: SendFetch, url: string, accept: string): Promise<Response> {
  const res = await ask(url, {
    headers: { accept, 'user-agent': 'ebda-status' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function mainCommit(ask: SendFetch, github: string): Promise<string> {
  const sha = (
    await (await read(ask, `${github}/commits/main`, 'application/vnd.github.sha')).text()
  ).trim();
  if (!SHA.test(sha)) throw new Error('no commit in the answer');
  return sha;
}

async function liveCommit(ask: SendFetch, health: string): Promise<string> {
  const body: unknown = await (await read(ask, health, 'application/json')).json();
  const commit = isRecord(body) ? body.commit : undefined;
  if (typeof commit !== 'string' || !SHA.test(commit)) throw new Error('no commit in the answer');
  return commit;
}

async function compare(
  ask: SendFetch,
  github: string,
  live: string,
  main: string
): Promise<Comparison> {
  const body: unknown = await (
    await read(ask, `${github}/compare/${live}...${main}`, 'application/vnd.github+json')
  ).json();
  if (!isRecord(body) || typeof body.status !== 'string' || !Array.isArray(body.files))
    throw new Error('no comparison in the answer');
  const commits = list(body.commits);
  const prs = commits.flatMap(c => {
    const message = isRecord(c.commit) ? String(c.commit.message) : '';
    const found = /\(#(\d+)\)\s*$/.exec(message.split('\n')[0]);
    return found ? [`#${found[1]}`] : [];
  });
  return {
    status: body.status,
    // GitHub's limit is on its entries; a renamed one carries two names
    listed: body.files.length,
    files: list(body.files).flatMap(f =>
      [f.filename, f.previous_filename].filter((n): n is string => typeof n === 'string')
    ),
    prs,
    more: Number(body.total_commits) > commits.length,
  };
}

function missing(c: Comparison): string {
  if (c.status === 'diverged') return 'It serves a commit that is not on main.';
  if (!c.prs.length) return 'The missing commits name no PR.';
  const shown = c.prs.slice(-10).reverse();
  const rest = c.prs.length - shown.length;
  const tail = rest > 0 || c.more ? ` and ${c.more ? 'more' : `${rest} more`}` : '';
  return `Missing: ${shown.join(', ')}${tail} (every PR since its version; not all of them may touch it).`;
}

/**
 * At most every 30 minutes. One GitHub request while every app serves main; one more for each different version that is not main.
 * One message when an app has been behind for three hours and one when it has caught up. Not knowing is never "all fine": it
 * leaves what is known about a gap as it was. An app that cannot be read has an alarm here; GitHub that cannot be read has
 * none, it is noted for the gap watch, so that one outage is one message (CANNOT ASK GITHUB).
 */
export async function runDeployWatch(
  env: AlertEnv,
  store: DeployStore,
  opts: Delivery & { ask?: SendFetch; onUnknown?: (text: string) => void } = {}
): Promise<string[]> {
  const now = opts.now ?? Date.now();
  if (!(await store.claimWatchRound(now, EVERY_MS, 'deploy-round'))) return [];
  const ask = opts.ask ?? ((u: string, i: RequestInit) => fetch(u, i));
  const api = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}`;
  const told: string[] = [];

  const canRead = async (name: string, what: string, failure: string | null) => {
    const text =
      failure === null
        ? `${what} can be read.`
        : `${what} could not be read three rounds in a row (${failure}), so whether a deploy is missing is not known.`;
    const verdict = {
      id: `read:${name}` as const,
      ok: failure === null,
      graceMs: READ_MS,
      overMs: READ_MS,
      text,
    };
    const event = await tell(env, store, verdict, Infinity, now, opts, e => [
      e === 'open' ? `CANNOT READ: ${name}` : `CAN READ AGAIN: ${name}`,
      `${text}\n${NOT_COMPARED}`,
    ]);
    if (event) told.push(`read:${name}:${event}`);
  };

  /** The app has every change to it: forget the gap, after saying so if it was told. */
  const caughtUp = async (app: string) => {
    const row = await store.deployRow(app);
    if (!row) return;
    if (row.told) {
      const sent = await deliver(
        env,
        `DEPLOYED: ${app} has every change to it again`,
        `It was behind main since ${stamp(row.since)}.\n${NOT_COMPARED}`,
        'info',
        opts
      );
      if (!sent) return;
      told.push(`${app}:resolved`);
    }
    await store.deployCaughtUp(app);
  };

  let github: string | null = null;
  let main: string | null = null;
  try {
    main = await mainCommit(ask, api);
  } catch (err) {
    github = reason(err);
  }
  const seen = new Map<string, Promise<Comparison>>();

  for (const [app, rules] of Object.entries(WATCHED_APPS)) {
    if (!rules) continue;
    let live: string | null = null;
    let failure: string | null = null;
    try {
      live = await liveCommit(ask, rules.health);
    } catch (err) {
      failure = reason(err);
    }
    await canRead(app, `The version ${app} serves`, failure);
    if (live === null || main === null) continue;
    const changes = [`${app} changes`, `What changed for ${app}`] as const;
    if (live === main) {
      await canRead(...changes, null);
      await caughtUp(app);
      continue;
    }
    let c: Comparison;
    try {
      const asked = seen.get(live) ?? compare(ask, api, live, main);
      seen.set(live, asked);
      c = await asked;
    } catch (err) {
      // a 404 here is a live commit GitHub does not know, not an outage
      github = `${reason(err)} comparing with the live commit`;
      continue;
    }
    // "behind": main is behind what is served, so the app has all of it
    const gap =
      c.status === 'diverged' || (c.status === 'ahead' && touchesApp(rules.paths, c.files));
    // A full list with none of the app's files in it tells nothing: what is known about a gap stays.
    const unknown = !gap && c.status === 'ahead' && c.listed >= FILE_LIMIT;
    await canRead(...changes, unknown ? `GitHub lists only ${FILE_LIMIT} changed files` : null);
    if (unknown) continue;
    if (!gap) {
      await caughtUp(app);
      continue;
    }
    const row = await store.deployBehind(app, live, now);
    if (row.told || now - row.since < BEHIND_MS) continue;
    const sent = await deliver(
      env,
      `NOT DEPLOYED: ${app} has been behind main since ${stamp(row.since)}`,
      `${missing(c)}\nIf nobody stopped it on purpose: gh workflow run cf-${app}-deploy.yml -R ${env.GITHUB_REPOSITORY} --ref main\n${NOT_COMPARED}`,
      'p1',
      opts
    );
    if (!sent) continue;
    await store.deployTold(app, now);
    told.push(`${app}:open`);
  }
  await store.noteGithub(github);
  if (github !== null)
    opts.onUnknown?.(
      `whether ${Object.keys(WATCHED_APPS).join(', ')} is behind main is not known (${github})`
    );
  return told;
}
