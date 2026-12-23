/**
 * The first minutes after an API deploy (alerts #693, #713, #714). A deploy restarts every isolate and Durable Object, so the first
 * requests pay a cold start, and an hour with several deploys went over the p95 budget on that alone. Two things here:
 *
 *  1. The first isolate that serves a NEW Worker version records when it saw it, in KV, and wakes every sign-in state instance once
 *     (empty batches: nothing is read or written). A woken instance is evicted again when idle, so this only helps the first
 *     requests. Cold samples of 2026-12-23 support the cold AuthState read as the cause: 0.9 to 1.46 s in AuthState right after a
 *     deploy, about 0.5 s on an idle Worker (public product list, two samples after a deploy).
 *     Isolates that see the version before KV has spread the record (about a minute) each wake once; none wakes twice, and
 *     waking calls no code that records a deploy, so it cannot loop.
 *  2. The hourly speed alert leaves DEPLOY_WINDOW_MS after each recorded deploy out of its p95 figure (never
 *     out of the 5xx rate). At most MAX_WINDOWS windows an hour,
 *     so at least 40 minutes always count and a slowdown that lasts longer than the window still shows. No record = nothing left out.
 *
 * The time is "first seen", not the version's creation time, so it needs no CI step. A rollback to a version that is no longer in the
 * list is recorded as a deploy, which is right: it restarts everything too.
 */
import logger from './logger';
import { cfBindings, type CfBindings, type KVNamespaceLike } from '../cf/bindings';
import { warmAuthState } from '../cf/auth-state-client';

export const DEPLOY_WINDOW_MS = 5 * 60_000;
export const MAX_WINDOWS = 4;
const KEY = 'deploy-window:seen';
const KEEP = 12;

type Kv = Pick<KVNamespaceLike, 'get' | 'put'>;
export interface Deploy {
  id: string;
  at: number;
}

async function readDeploys(kv: Kv): Promise<Deploy[]> {
  const v = JSON.parse((await kv.get(KEY)) ?? '[]') as unknown;
  if (!Array.isArray(v)) return [];
  return v.filter(
    (d): d is Deploy =>
      typeof (d as Deploy | null)?.id === 'string' && Number.isFinite((d as Deploy).at)
  );
}

/** Record `id` if it is new, then run `warm` once. No TTL: an expired list would make today's version look newly deployed. */
export async function noteDeployment(
  id: string,
  kv: Kv,
  warm: () => Promise<unknown>,
  now: number
): Promise<boolean> {
  const seen = await readDeploys(kv);
  if (seen.some(d => d.id === id)) return false;
  await kv.put(KEY, JSON.stringify([...seen, { id, at: now }].slice(-KEEP)));
  await warm();
  return true;
}

let notedId: string | undefined;

/** Called for every request; does its work once per isolate. Never set on a test Worker (DEV_STATS): it would wake ~100 objects. */
export function noteDeploymentOnce(
  env: CfBindings,
  ctx: { waitUntil(p: Promise<unknown>): void },
  now: number = Date.now()
): void {
  const id = env.CF_VERSION_METADATA?.id;
  const { KV_CACHE: kv, AUTH_STATE: ns } = env;
  if (!id || !kv || !ns || env.DEV_STATS === '1' || notedId === id) return;
  notedId = id;
  ctx.waitUntil(
    noteDeployment(id, kv, () => warmAuthState(ns), now).catch(err =>
      logger.warn({ err }, '[deploy-window] could not record the deploy')
    )
  );
}

/**
 * The SQL that leaves the post-deploy windows of the last hour out, or '' when no deploy is known (nothing is excluded on a guess).
 * Integers only, so nothing from KV reaches the query as text.
 */
export async function deployExclusionSql(
  kv: Kv | undefined = cfBindings()?.KV_CACHE,
  now: number = Date.now()
): Promise<string> {
  if (!kv) return '';
  try {
    return (await readDeploys(kv))
      .filter(d => d.at + DEPLOY_WINDOW_MS > now - 3_600_000 && d.at <= now)
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_WINDOWS)
      .map(d => {
        const from = Math.floor(d.at / 1000);
        const to = from + DEPLOY_WINDOW_MS / 1000;
        return ` AND NOT (toUnixTimestamp(timestamp) >= ${from} AND toUnixTimestamp(timestamp) < ${to})`;
      })
      .join('');
  } catch (err) {
    logger.warn({ err }, '[deploy-window] could not read the deploys');
    return '';
  }
}
