// Ruling BACKUP-WATCH-1: the nightly backup is started by GitHub's schedule, which starts it hours late or not at all, and a run
// that never starts cannot page. This Worker runs on Cloudflare's own cron, so it looks at the STORED backup (never at a run
// status) and pages once a day while the newest complete set is too old. It only lists and reads the bucket; every object is encrypted.
// The layout is written by scripts/ops/lib/cf-backup.mjs (this Worker imports nothing from outside, tests/unit/status-independence).
import { mirrorToBrain, sendTelegram, type AlertEnv, type SendFetch } from './alert';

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
export type WatchId = 'backup' | 'drill';
export type WatchEvent = 'open' | 'resolved' | null;

interface Verdict {
  id: WatchId;
  ok: boolean;
  /** How long the problem must last before it pages (a single failed read is not a missing backup). */
  graceMs: number;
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
interface WatchStore {
  claimWatchRound(now: number, everyMs: number): boolean | Promise<boolean>;
  watchEvent(
    id: WatchId,
    ok: boolean,
    graceMs: number,
    repeatMs: number,
    now: number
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
    const event = await store.watchEvent(v.id, v.ok, v.graceMs, REPEAT_MS, now);
    if (!event) continue;
    const head = event === 'open' ? `BACKUP ALARM: ${v.text}` : `BACKUP OK AGAIN: ${v.text}`;
    const text = `Ebda Store operations\n${head}\nWhat to do: docs/DB-BACKUP-RESTORE.md, "Backup alarm"`;
    if (!(await sendTelegram(env, text, opts.send))) {
      opts.onUndelivered?.(head);
      continue;
    }
    await store.watchTold(v.id, event, now);
    await mirrorToBrain(env, text, event === 'open' ? 'p1' : 'info', opts.send);
    told.push(`${v.id}:${event}`);
  }
  return told;
}
