/**
 * Ruling WEB-TTFB-TIMING-1: where a storefront request waits, in the `Server-Timing` header of its HTML response.
 *
 * Why: the first request after a quiet spell took 2.6 s (register row 252) and nothing said which wait it was: the Worker
 * startup is 38 ms of CPU, the API tallies its own storage calls (`apps/api/src/lib/io-tally.ts`) but the storefront
 * showed only `earlyhints`. This adds the storefront's side, so one cold `curl -D -` names the biggest wait.
 *
 * Cheap and safe by construction:
 *  - No new calls. It times the awaits the request already makes (the API fetches, the edge-cache layer, the Next render)
 *    with `performance.now()`, and reads the `Server-Timing` header the API already sends back.
 *  - Phase NAMES and DURATIONS only. No host, path, id, address or cookie ever enters the header: an API call is classified
 *    by the fixed word `resolve` / `auth` / `data`, never by its URL.
 *  - Numbers are what had finished when the response head was built (that is what TTFB waited for); the streaming of the
 *    body afterwards is not included.
 *
 * Header, in this order, each part only when it happened:
 *   resolve;desc="<calls>";dur=<ms>   API store lookups (`/public/store/resolve`), summed
 *   auth;desc="<calls>";dur=<ms>      API calls under `/auth/` (session), summed
 *   data;desc="<calls>";dur=<ms>      every other API call, summed (parallel calls add up: this can exceed `origin`)
 *   api-<kind>;desc="<calls>";dur=<ms>  the API's own storage tally per source, summed over those calls:
 *                                     d1, store-do, auth-state, do-other, accounts, kv, and `api-handler` (its handler time)
 *   r2;desc="<calls>";dur=<ms>        the Worker's own R2 reads/writes (purge epochs, remembered store lookup)
 *   origin;dur=<ms>                   the Next render, from the call to the first response head
 *   edge;desc="<HIT|MISS|...>"        what the edge HTML cache did (from its own response marker)
 *   total;dur=<ms>                    request start to response head
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Phase {
  n: number;
  ms: number;
}
interface Timing {
  t0: number;
  phases: Map<string, Phase>;
}

const als = new AsyncLocalStorage<Timing | null>();
const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The only API storage kinds that may appear (the API's own `io-tally` names) plus its handler time. */
const API_KINDS = new Set([
  'd1',
  'store-do',
  'auth-state',
  'do-other',
  'accounts',
  'kv',
  'handler',
]);

/** Run `fn` with a timing context: everything awaited inside is attributed to this request. */
export function runTimed<T>(fn: () => Promise<T>): Promise<T> {
  return als.run({ t0: now(), phases: new Map() }, fn);
}

function add(t: Timing, name: string, ms: number, calls = 1): void {
  const p = t.phases.get(name) ?? { n: 0, ms: 0 };
  p.n += calls;
  p.ms += ms;
  t.phases.set(name, p);
}

/** Time one awaited step of the request (a no-op wrapper outside `runTimed`). */
export async function timePhase<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t = als.getStore();
  if (!t) return fn();
  const start = now();
  try {
    return await fn();
  } finally {
    add(t, name, now() - start);
  }
}

/** The fixed word an API path is filed under. Never the path itself. */
// pq-allow(unused-export): test seam, imported by apps/web/request-timing.test.ts
export function apiPhaseOf(pathname: string): 'resolve' | 'auth' | 'data' {
  if (/\/public\/store\/resolve\/?$/.test(pathname)) return 'resolve';
  if (/\/auth(\/|$)/.test(pathname)) return 'auth';
  return 'data';
}

/** `d1;desc="2";dur=60.0, auth-state;dur=12` -> the kinds we know, with their durations. Anything else is ignored. */
// pq-allow(unused-export): test seam, imported by apps/web/request-timing.test.ts
export function parseApiServerTiming(value: string | null): Array<{ kind: string; ms: number }> {
  if (!value) return [];
  const out: Array<{ kind: string; ms: number }> = [];
  for (const part of value.split(',')) {
    const [name, ...params] = part.trim().split(';');
    const kind = name?.trim() ?? '';
    if (!API_KINDS.has(kind)) continue;
    const dur = params.map(p => p.trim()).find(p => p.startsWith('dur='));
    const ms = dur ? Number(dur.slice(4)) : NaN;
    if (Number.isFinite(ms) && ms >= 0) out.push({ kind, ms });
  }
  return out;
}

/**
 * Time one fetch to the API origin: the wait until its response head, filed under resolve / auth / data, plus the API's own
 * storage tally from its response. Anything not for the API origin passes through untimed.
 */
export async function timeApiFetch(
  input: RequestInfo | URL,
  apiOrigin: string,
  call: () => Promise<Response>
): Promise<Response> {
  const t = als.getStore();
  if (!t) return call();
  let path = '';
  try {
    const u = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    if (u.origin !== apiOrigin) return call();
    path = u.pathname;
  } catch {
    return call();
  }
  const start = now();
  const res = await call();
  add(t, apiPhaseOf(path), now() - start);
  for (const { kind, ms } of parseApiServerTiming(res.headers.get('server-timing')))
    add(t, `api-${kind}`, ms);
  return res;
}

/** The Worker's own R2 bucket, with each operation timed under `r2` (the same object otherwise). */
export function timedR2<B extends object>(bucket: B | undefined): B | undefined {
  if (!bucket) return bucket;
  return new Proxy(bucket, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => timePhase('r2', async () => v.apply(target, args));
    },
  });
}

const fmt = (n: number): string => n.toFixed(1);

/** The header value for the phases recorded so far, or null when nothing ran in a timing context. */
// pq-allow(unused-export): test seam, imported by apps/web/request-timing.test.ts
export function serverTimingValue(edgeState?: string | null): string | null {
  const t = als.getStore();
  if (!t) return null;
  const parts: string[] = [];
  const entry = (name: string, label: string = name) => {
    const p = t.phases.get(name);
    if (p) parts.push(`${label};desc="${p.n}";dur=${fmt(p.ms)}`);
  };
  entry('resolve');
  entry('auth');
  entry('data');
  for (const kind of API_KINDS) entry(`api-${kind}`, `api-${kind}`);
  entry('r2');
  const origin = t.phases.get('origin');
  if (origin) parts.push(`origin;dur=${fmt(origin.ms)}`);
  const state = (edgeState ?? '').replace(/[^A-Za-z-]/g, '').slice(0, 16);
  if (state) parts.push(`edge;desc="${state}"`);
  parts.push(`total;dur=${fmt(now() - t.t0)}`);
  return parts.join(', ');
}

/**
 * Stamp the HTML response with the timing (call INSIDE `runTimed`). Non-HTML, redirects-with-no-body and upgrades are left as they
 * are. A copy of the response, body untouched, so a streamed page is not buffered. Replaces any `server-timing` an edge-cached copy
 * carried: the numbers are this request's.
 */
export function withServerTiming(res: Response): Response {
  if (res.status === 101) return res;
  if (!(res.headers.get('content-type') ?? '').toLowerCase().includes('text/html')) return res;
  const value = serverTimingValue(
    res.headers.get('x-store-edge') ?? res.headers.get('x-demo-edge')
  );
  if (!value) return res;
  const out = new Response(res.body, res);
  out.headers.set('server-timing', value);
  return out;
}
