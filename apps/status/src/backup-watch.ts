// Ruling BACKUP-WATCH-1: the nightly backup is started by GitHub's schedule, which starts it hours late or not at all, and a run
// that never starts cannot page. This Worker runs on Cloudflare's own cron, so it looks at the STORED backup (never at a run
// status) and pages once a day while the newest complete set is too old. It only lists and reads the bucket; every object is encrypted.
// The layout is written by scripts/ops/lib/cf-backup.mjs (this Worker imports nothing from outside, tests/unit/status-independence).
import { mirrorToBrain, sendTelegram, type AlertEnv, type SendFetch } from './alert';
import { NOT_COMPARED, WATCHED_APPS } from './deploy-paths';

const HOUR = 3_600_000;
const BACKUP_MAX_AGE_MS = 26 * HOUR;
/** The drill runs twice a week (cf-backup-drill.yml); 8 days = at least two were missed or failed. */
const DRILL_MAX_AGE_MS = 8 * 24 * HOUR;
/** The check rides on the 5-minute probe tick but reads the bucket only this often. */
const WATCH_EVERY_MS = 55 * 60_000; // an hour, less the jitter of the tick
/** True on the second bad round in a row, never on the first. */
const TWO_ROUNDS_MS = 50 * 60_000;
/** A problem that lasts is said again once a day: a day less half a round, so the message does not slip an hour later every day. */
const REPEAT_MS = 23.5 * HOUR;
const DAILY_PREFIX = 'cf/daily/';
const DRILL_KEY = 'cf/drill.json';
const REQUIRED = ['d1-ebda-platform', 'd1-ebda-identity'];

/** The only two operations this Worker may use on the backup bucket. */
// pq-allow(unused-export): imported by apps/status/env.d.ts (the binding type) and the test
export type BackupReader = Pick<R2Bucket, 'get' | 'list'>;
export type WatchId = 'backup' | 'drill' | 'gap' | 'gap-read' | `read:${string}`;
export type WatchEvent = 'open' | 'resolved' | null;

interface Verdict {
  id: WatchId;
  ok: boolean;
  /** How long the problem must last before it pages (a single failed read is not a missing backup). */
  graceMs: number;
  /** How long it must stay good before "over" is said; without it, one good round is enough. */
  overMs?: number;
  text: string;
}

const hours = (ms: number): number => Math.floor(ms / HOUR);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** An instant that has already happened, or null. A date in the future must never make an old backup look fresh. */
function pastInstant(v: unknown, now: number): number | null {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) && t <= now + HOUR ? t : null;
}

async function readJson(bucket: BackupReader, key: string): Promise<unknown> {
  const obj = await bucket.get(key);
  if (!obj) return null;
  const body = await obj.text(); // a failed read throws (unreadable); only bad JSON counts as a broken file
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** When this set was taken, or null when it is not complete: both databases, at least one store, every object there at full size. */
function completeSetTakenAt(
  manifest: unknown,
  sizes: Map<string, number>,
  now: number
): number | null {
  if (!isRecord(manifest) || !isRecord(manifest.artifacts)) return null;
  const { artifacts } = manifest;
  const names = Object.keys(artifacts);
  if (!REQUIRED.every(n => names.includes(n)) || !names.some(n => n.startsWith('do-'))) return null;
  for (const entry of Object.values(artifacts)) {
    if (!isRecord(entry) || typeof entry.key !== 'string' || !Number(entry.encBytes)) return null;
    if (sizes.get(entry.key) !== entry.encBytes) return null;
  }
  return pastInstant(manifest.takenAt, now);
}

async function checkBackup(bucket: BackupReader, now: number): Promise<Verdict> {
  const bad = (text: string, graceMs = 0): Verdict => ({ id: 'backup', ok: false, graceMs, text });
  try {
    const sizes = new Map<string, number>();
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix: DAILY_PREFIX, cursor });
      for (const o of page.objects) sizes.set(o.key, o.size);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    const manifests = [...sizes.keys()]
      .filter(k => k.endsWith('/manifest.json'))
      .sort()
      .reverse();
    let broken = 0;
    for (const key of manifests) {
      const takenAt = completeSetTakenAt(await readJson(bucket, key), sizes, now);
      if (takenAt === null) {
        broken += 1;
        continue;
      }
      const age = now - takenAt;
      const note = broken ? ` ${broken} newer set(s) are incomplete.` : '';
      if (age <= BACKUP_MAX_AGE_MS)
        return { id: 'backup', ok: true, graceMs: 0, text: `newest complete set: ${hours(age)} h` };
      return bad(`The newest complete data backup is ${hours(age)} hours old (limit 26).${note}`);
    }
    return bad(
      broken
        ? `No complete data backup is stored: ${broken} set(s) found, all incomplete.`
        : 'No data backup is stored at all.'
    );
  } catch (err) {
    const name = err instanceof Error ? err.name : 'error';
    return bad(
      `The backup storage cannot be read (${name}), so its age is unknown.`,
      TWO_ROUNDS_MS
    );
  }
}

async function checkDrill(bucket: BackupReader, now: number): Promise<Verdict> {
  const bad = (text: string, graceMs = 0): Verdict => ({ id: 'drill', ok: false, graceMs, text });
  try {
    const rec = await readJson(bucket, DRILL_KEY);
    const passedAt = isRecord(rec) ? pastInstant(rec.lastPassedAt, now) : null;
    // The record is written by the backup job, so it appears only after the first backup that follows this release.
    if (passedAt === null) return bad('No passed restore drill is on record.', 48 * HOUR);
    const age = now - passedAt;
    if (age > DRILL_MAX_AGE_MS)
      return bad(
        `The last passed restore drill is ${Math.floor(hours(age) / 24)} days old (limit 8).`
      );
    return { id: 'drill', ok: true, graceMs: 0, text: `last passed drill: ${hours(age)} h` };
  } catch (err) {
    const name = err instanceof Error ? err.name : 'error';
    // Unreadable storage already pages through the backup check; this one waits so one outage is one message.
    return bad(`The restore drill record cannot be read (${name}).`, 48 * HOUR);
  }
}

/** What the Durable Object remembers between rounds (store.ts). */
export interface WatchStore {
  claimWatchRound(now: number, everyMs: number, key?: string): boolean | Promise<boolean>;
  /** Why the deploy watch could not read GitHub in its last round (deploy-watch.ts), or null. */
  githubNote(): string | null | Promise<string | null>;
  watchEvent(
    id: WatchId,
    ok: boolean,
    graceMs: number,
    repeatMs: number,
    now: number,
    overMs?: number
  ): WatchEvent | Promise<WatchEvent>;
  watchTold(id: WatchId, event: 'open' | 'resolved', now: number): void | Promise<void>;
}

/**
 * One round: at most once an hour. One message when a problem starts, one a day while it lasts and one when it ends. The state moves
 * on only after Telegram accepted the message, so an undelivered one is tried again next round. Returns the events that were delivered.
 */
export async function runBackupWatch(
  env: AlertEnv & { DB_BACKUPS: BackupReader },
  store: WatchStore,
  opts: { now?: number; send?: SendFetch; onUndelivered?: (text: string) => void } = {}
): Promise<string[]> {
  const now = opts.now ?? Date.now();
  if (!(await store.claimWatchRound(now, WATCH_EVERY_MS))) return [];
  const verdicts = await Promise.all([
    checkBackup(env.DB_BACKUPS, now),
    checkDrill(env.DB_BACKUPS, now),
  ]);
  const told: string[] = [];
  for (const v of verdicts) {
    const event = await tell(env, store, v, REPEAT_MS, now, opts, event => [
      event === 'open' ? `BACKUP ALARM: ${v.text}` : `BACKUP OK AGAIN: ${v.text}`,
      'What to do: docs/DB-BACKUP-RESTORE.md, "Backup alarm"',
    ]);
    if (event) told.push(`${v.id}:${event}`);
  }
  return told;
}

export interface Delivery {
  now?: number;
  send?: SendFetch;
  onUndelivered?: (text: string) => void;
}

/** One operations message; true only when Telegram took it. */
export async function deliver(
  env: AlertEnv,
  head: string,
  next: string,
  priority: 'p1' | 'info',
  opts: Delivery
): Promise<boolean> {
  const text = `Ebda Store operations\n${head}\n${next}`;
  if (!(await sendTelegram(env, text, opts.send))) {
    opts.onUndelivered?.(head);
    return false;
  }
  await mirrorToBrain(env, text, priority, opts.send);
  return true;
}

/** Sends the message a verdict calls for, if any; returns the event only when Telegram took it. */
export async function tell(
  env: AlertEnv,
  store: WatchStore,
  v: Verdict,
  repeatMs: number,
  now: number,
  opts: Delivery,
  lines: (event: 'open' | 'resolved') => [head: string, next: string]
): Promise<WatchEvent> {
  const event = await store.watchEvent(v.id, v.ok, v.graceMs, repeatMs, now, v.overMs);
  if (!event) return null;
  const [head, next] = lines(event);
  if (!(await deliver(env, head, next, event === 'open' ? 'p1' : 'info', opts))) return null;
  await store.watchTold(v.id, event, now);
  return event;
}

// The deploy gap check (cf-deploy-gap.yml) is also started by GitHub's schedule, so it cannot report its own absence. This reads its
// public run list: no key, about 2,900 reads a month. "No run for a day" and "GitHub could not be asked" are separate alarms.
const gapRunsUrl = (repo?: string) =>
  `https://api.github.com/repos/${repo}/actions/workflows/cf-deploy-gap.yml/runs?branch=main&per_page=5&exclude_pull_requests=true`;
const GAP_EVERY_MS = 14 * 60_000; // every third tick, less its jitter
// The cron asks for every 30 minutes, but GitHub starts schedules late or drops them: in the week to 2026-12-22 the
// three-hourly ones of this repository were up to 21 hours apart. A shorter limit would raise and clear this alarm every day.
const GAP_MAX_AGE_MS = 24 * HOUR;
/** Rounds are 15 minutes apart: the fourth failure in a row is the first to pass this, and the fourth answer in a row ends it. */
const GAP_READ_GRACE_MS = 40 * 60_000;
const GAP_ASK_TIMEOUT_MS = 10_000;

/** When the check last ran to an end (null: none listed). Throws when GitHub did not give a run list. */
async function lastGapRun(ask: SendFetch, now: number, repo?: string): Promise<number | null> {
  const res = await ask(gapRunsUrl(repo), {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'ebda-status' },
    signal: AbortSignal.timeout(GAP_ASK_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (!isRecord(body) || !Array.isArray(body.workflow_runs)) throw new Error('no run list');
  const ran = body.workflow_runs.flatMap((r: unknown) => {
    // a cancelled or skipped run checked nothing
    if (!isRecord(r) || (r.conclusion !== 'success' && r.conclusion !== 'failure')) return [];
    const at = pastInstant(r.updated_at, now);
    return at === null ? [] : [at];
  });
  return ran.length ? Math.max(...ran) : null;
}

/** At most every 15 minutes. One message when an alarm starts and one when it is over, none in between. */
export async function runGapWatch(
  env: AlertEnv,
  store: WatchStore,
  opts: Delivery & { ask?: SendFetch } = {}
): Promise<string[]> {
  const now = opts.now ?? Date.now();
  if (!(await store.claimWatchRound(now, GAP_EVERY_MS, 'gap-round'))) return [];
  let last: number | null = null;
  let failure: string | null = null;
  try {
    last = await lastGapRun(opts.ask ?? ((u, i) => fetch(u, i)), now, env.GITHUB_REPOSITORY);
  } catch (err) {
    // an HTTP status or our own words; anything else is named by its kind (TimeoutError, SyntaxError)
    failure = !(err instanceof Error) ? 'error' : err.name === 'Error' ? err.message : err.name;
  }

  const told: string[] = [];
  const say = async (v: Verdict, started: string, over: string, next: string) => {
    const event = await tell(env, store, v, Infinity, now, opts, e => [
      e === 'open' ? `${started}: ${v.text}` : `${over}: ${v.text}`,
      next,
    ]);
    if (event) told.push(`${v.id}:${event}`);
  };
  // One outage, one message: what the deploy watch could not read from GitHub is said here too.
  const note = await store.githubNote();
  const unread = failure ?? note;
  const unknown = [
    ...(failure === null ? [] : ['whether the deploy gap check runs']),
    ...(note === null ? [] : [`whether ${Object.keys(WATCHED_APPS).join(', ')} is behind main`]),
  ].join(' and ');
  await say(
    {
      id: 'gap-read',
      ok: unread === null,
      graceMs: GAP_READ_GRACE_MS,
      overMs: GAP_READ_GRACE_MS,
      text:
        unread === null
          ? 'GitHub can be read.'
          : `GitHub could not be read for over 40 minutes (${unread}), so ${unknown} is not known. ${NOT_COMPARED}`,
    },
    'CANNOT ASK GITHUB',
    'GITHUB ANSWERS AGAIN',
    "What to do: open the repository's Actions page and look at 'Deploy gap'."
  );
  // without an answer nothing is known, so the "not running" alarm stays as it was
  if (failure === null) {
    const age = last === null ? null : now - last;
    await say(
      {
        id: 'gap',
        ok: age !== null && age <= GAP_MAX_AGE_MS,
        graceMs: 0,
        text:
          age === null
            ? 'GitHub lists no finished run of the deploy gap check.'
            : `the deploy gap check last finished ${hours(age)} hours ago (limit 24).`,
      },
      'DEPLOY GAP CHECK NOT RUNNING',
      'DEPLOY GAP CHECK RUNNING AGAIN',
      `What to do: gh workflow run cf-deploy-gap.yml -R ${env.GITHUB_REPOSITORY}`
    );
  }
  return told;
}
