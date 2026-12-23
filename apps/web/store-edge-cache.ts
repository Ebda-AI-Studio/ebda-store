import { parseStoreHost, resolveDefaultLanguage, storeHost, storeSuffixes } from '@ebda/shared';
import { canonicalEdgeCookie, edgeCookieClass } from './src/lib/cookie-names';
import { MISS_MEMO_TTL_MS, noteDefinitiveMiss } from './resolve-miss-memo';
import { renewNonce } from './csp-nonce-renew';
import { carryCompleteness, renderWasComplete } from './render-completeness';
import { EdgeDeadlineError, withEdgeDeadline } from './edge-deadline';
import { buildScopedKey } from './edge-build-id';
import {
  acceptsHtmlDocument,
  isExplicitlyUncacheable,
  isStorableHtml,
  reissueLangCookie,
  urlLocaleOf,
  type UrlLocale,
} from './edge-html-lang';

export { urlLocaleOf };
/**
 * Ruling STORE-EDGE-1 (SEO-2 / P14): real merchant storefront HTML from the Cloudflare edge, purged per store on every write.
 *
 * WHY: storefront HTML was `private, no-store` with a 0.8-1.0 s warm and 2-11 s cold render, so Googlebot and first
 * visitors always met the slow path. The demo showroom already has this (Ruling DEMO-EDGE-1, demo-edge-cache.ts); this is
 * the same Workers Cache API layer for REAL stores. Two gates, both must hold:
 *   STOREFRONT_HTML_EDGE_HOSTS  `all` (every store host, the launch default since S2-REVIVE / Ruling STORE-EDGE-2) or a
 *                               comma list of exact store hosts. Empty = nobody.
 *   the store must also pass the API resolver (active, not a draft/inactive store), fail closed on doubt.
 * One-step off switch: the Worker secret `STOREFRONT_HTML_EDGE_OFF=1` (read in sentry-worker-entry.ts; a `wrangler secret
 * put` is a new version at once, no build). Purge epochs keep being recorded while it is off, so switching back on never
 * serves a page rendered before a purge that happened in between.
 *
 * WHAT IS CACHED: an anonymous GET of an HTML page from a visitor whose only cookies are the language cookie
 * (`ebda-language=ar|en`, or the old `force-language`), the cookie-consent cookie and PostHog's analytics cookie
 * (COST-LIMITS-1216: after the first click on the banner nearly every visitor carries one). The consent cookie's VALUE changes
 * the page (pixel scripts are rendered only after marketing consent), so it is part of the key (none / refused / accepted) and
 * the page is rendered from a canonical cookie header, never from the visitor's own. Any other cookie (auth, draft, cart), a
 * malformed consent cookie, Authorization, RSC/prefetch/action headers,
 * a spoofed host header, a non-HTML request or a personalised path (cart, checkout, account, auth, wishlist, search,
 * compare, review, unsubscribe, affiliate, ...; with or without a `/ar|/en` prefix) bypasses. A non-200 is never stored.
 * The client is always told `private, no-store`: the copy lives only in this Worker.
 *   LANGUAGE (LOCALE-PATHS-1): on a `/ar|/en` path the URL decides the language (the cookie is ignored by the render), so
 *   the key has no language part and the only Set-Cookie the render may carry is the matching `ebda-language=<url
 *   locale>`, which is stripped from the stored copy and re-issued to each visitor whose cookie differs. Without this a
 *   first visitor (no cookie yet = always a Set-Cookie) was never cached: measured on storedemo.ebda.app/ar 2026-11-09,
 *   2.95 s TTFB cookie-less vs a HIT with the cookie. On an unprefixed path the cookie language is part of the key and any
 *   Set-Cookie still refuses storage.
 *   QUERY: none, except click-tracking parameters (utm_*, fbclid, gclid, ttclid, ...) on any path, which are
 *   dropped from the key AND from the request the page is rendered from, so one visitor's click id never lands in a copy
 *   served to another (the browser keeps its own URL; the Next client router reads `window.location`). Any other
 *   parameter (filters, paging, preview, look) bypasses.
 *   COALESCING: concurrent misses for the same key in one isolate share one render (a viral spike after a purge).
 *
 * PURGE (NEVER-stale: price, stock, status, theme, layout): the API already calls POST /api/revalidate with the storefront
 * tags on every store write (revalidateStorefront: products/categories/bundles/layout/pwa:<storeId>, store-domain/slug:<host>).
 * This Worker sees that call first, and after the Next handler accepts it writes a per-store EPOCH to R2 (strongly
 * consistent, global, already bound as NEXT_INC_CACHE_R2_BUCKET). A stored page is served only if no epoch for its host, its
 * store id or the global `all` key is newer than the moment its render STARTED, so a write that lands mid-render can only
 * make the copy invalid. An unreadable epoch or an unmapped tag fails closed (bypass / invalidate everything). Cache API
 * `delete` would clear one data centre only; the epoch reaches all of them.
 *
 * CACHE CLASS: price/stock/gold-rate price/status/theme/layout = NEVER-stale, event-invalidated as above; categories, blog
 * and static pages = BOUNDED-stale under the same purge (category writes purge `categories:<id>` since S2-REVIVE; blog
 * writes purge `blog:<id>` since STORE-EDGE-4). The TTL (fresh 300 s since COST-LIMITS-1216, then served stale for up to {@link STORE_EDGE_STALE_S}
 * = 6 h while one request refreshes) is only an outer bound and applies the same epoch check to the stale copy.
 * STORE-EDGE-4 (quiet hours, measured 2026-11-14/15 on ebda-web: p50 2-4 s, p99 6-12 s at 100-300 req/h because a page
 * not asked for within the old 600 s window was a MISS, a cold render in front of the shopper): the stale window grew from
 * 10 min to 6 h so a quiet-hour visitor gets the copy at once and the refresh runs in waitUntil. This is safe ONLY because
 * every write that changes what a page renders purges its store's epoch (map and guard: tests/unit/storefront-edge-write-paths.test.ts);
 * the TTL is no longer what keeps price/stock right, so a write path that stops purging is a bug, not a 10-minute blip.
 * A lost purge is NOT left to the TTL: the API's in-request attempt (3 tries) is the fast path, and a purge it cannot land is
 * queued (`storefront-purge-retry`, jobs queue: retries with backoff, then the dead-letter path raises the P1 alert). Bundle sale
 * windows change buyability with no write, so the API schedules a purge at each boundary (`storefront-bundle-boundary`) AND
 * publishes the next boundary as `bundle-boundary:<id>:<ms>`, which caps a cached page's life there (see bumpEpochs). Residuals (Ruling STORE-EDGE-2, cost if wrong: a shopper sees an old listing price or
 * stock figure for that long; checkout re-reads both from the store and stays authoritative): (1) the order path coalesces
 * its purge to one per 10 s per store (public-cache.ts ORDER_PURGE_COALESCE_MS); (2) a purge the API could not deliver
 * (secret missing, Worker down) leaves the copy until the TTL, the same floor the Next data cache already has; (3) each
 * isolate remembers an epoch it read for {@link EPOCH_MEMO_MS} (2 s, the NZ-D3 window), so another isolate may serve a
 * pre-purge copy for up to 2 s (the isolate that took the purge forgets at once); (4) a render that starts right after a
 * purge reads the API, whose KV L1 is eventually consistent (<= 60 s, Ruling NZ-D1/EDGE-API-1 residual), so it can store a
 * copy that is one KV window old until the next purge or the TTL.
 *
 * BUILD (Ruling EDGE-BUILD-1, NEVER-stale): the HTML names `/_next/static` files that exist only in the Worker version
 * that rendered it, and a deploy is not a store write, so no epoch moves. Every entry is therefore stored under that
 * version's id ({@link buildScopedKey}; `deps.build`): a new version starts from an empty key space and never reads a
 * copy an older build rendered. No version id = the layer does not cache.
 */
export const STORE_EDGE_FRESH_S = 300;
/**
 * How long the REMEMBERED STORE LOOKUP (not a page) is used without an epoch check. Kept at 60 s on purpose: a store that was
 * suspended or re-hosted must stop resolving within a minute, whatever the page TTL is.
 */
const LOOKUP_FRESH_S = 60;
export const STORE_EDGE_STALE_S = 21_600;
const META = 'x-store-edge-meta';

/**
 * Personalised, bearer-link or non-page roots (checked after any `/ar|/en` prefix is removed). `o` is the guest order page
 * `/o/<token>` (order status and the InstaPay transfer section: moves on every status change, which does not purge). The
 * account, order, return, track, invoice, payment and credential pages are listed too, whether or not a route exists today:
 * a page that appears later under one of these names must start out uncached, not cached by default.
 */
const BYPASS_PATH =
  /^\/(api|_next|checkout|cart|account|admin|auth|login|register|orders|order|o|track|invoice|invoices|pay|payment|payments|return|verify-email|reset-password|forgot-password|wishlist|search|compare|review|unsubscribe|sms-unsubscribe|affiliate|q|landing-preview|og|feeds|llms\.txt)(\/|$)/;
/** Click-tracking parameters that never change the page (dropped on a `/ar|/en` path, see QUERY above). */
const TRACKING_PARAM =
  /^(utm_[a-z_]{1,20}|fbclid|gclid|gbraid|wbraid|dclid|msclkid|ttclid|twclid|igshid|srsltid|yclid|mc_cid|mc_eid|_gl|li_fat_id)$/;
/** `STOREFRONT_HTML_EDGE_HOSTS=all`: every host the store resolver vouches for. */
const ALL_HOSTS = '*';
const SAFE_PATH = /^\/[A-Za-z0-9._~%/-]*$/;

export interface R2Like {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string): Promise<unknown>;
}
export interface CacheLike {
  match(key: string): Promise<Response | undefined>;
  put(key: string, res: Response): Promise<void>;
}
export interface StoreVerdict {
  ok: boolean;
  /** The store id from the resolver (epoch key). */
  id?: string;
  /** `settings.defaultLanguage` resolved (unset = the region default), for the edge locale redirect. */
  defaultLanguage?: 'ar' | 'en';
  /**
   * The resolver answered a DEFINITIVE 404 ("no store owns this host"). Carried on the verdict itself, so a request that reads the
   * remembered verdict sees the miss without reading the shared memo
   * (row 3735: the legacy-host redirect read the memo only and bounced every later request to a 404).
   */
  miss?: boolean;
}
export interface StoreEdgeDeps {
  allow: Set<string>;
  r2: R2Like | undefined;
  cache: CacheLike;
  /** The Worker version id (`edgeBuildId(env)`), part of every key; null = this layer does not cache (EDGE-BUILD-1). */
  build: string | null;
  verdict(host: string): Promise<StoreVerdict>;
  now(): number;
  /** Counts one outcome (`HIT|STALE|MISS|COALESCED|UNSTORED|BYPASS`, plus the bypass reason); the Worker samples it into Analytics Engine. */
  count?(state: string, reason: string): void;
}
type Ctx = { waitUntil(p: Promise<unknown>): void };
type Origin = (request: Request) => Promise<Response>;

interface Meta {
  at: number;
  host: string;
  id: string;
  /** Stored pages: when the store lookup the page may be built from was read; the page's 6 h count from here. */
  lookupAt?: number;
}

/** Parse the allowlist: the single word `all`, or exact lower-case hosts only (no wildcards). */
export function parseAllowlist(raw: unknown): Set<string> {
  if (typeof raw !== 'string') return new Set();
  if (raw.trim().toLowerCase() === 'all') return new Set([ALL_HOSTS]);
  return new Set(
    raw
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(s => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s))
  );
}

/** The Worker's switches: the secret `STOREFRONT_HTML_EDGE_OFF=1` wins over the host list (Ruling STORE-EDGE-2). */
export function edgeAllowlistFromEnv(env: {
  STOREFRONT_HTML_EDGE_HOSTS?: unknown;
  STOREFRONT_HTML_EDGE_OFF?: unknown;
}): Set<string> {
  if (env.STOREFRONT_HTML_EDGE_OFF === '1') return new Set();
  return parseAllowlist(env.STOREFRONT_HTML_EDGE_HOSTS);
}

/**
 * The strict cache key for this request, or null when it must not touch the layer. This is the request's part only:
 * `serveStoreEdge` stores it under the running Worker version (Ruling EDGE-BUILD-1).
 */
export function storeEdgeKey(request: Request, allow: Set<string>): string | null {
  return storeEdgeDecision(request, allow).key;
}

/** Why a request was not cached; `none` = it was not a storefront page request at all (not counted). */
type BypassReason = 'none' | 'cookie' | 'query' | 'path' | 'header' | 'host';

/** The key, or the reason there is none (counted by {@link serveStoreEdge}, COST-LIMITS-1216). */
// pq-allow(unused-export): the test seam for the key table and the bypass reasons (tests/unit/store-edge-cpu-1216.test.ts)
export function storeEdgeDecision(
  request: Request,
  allow: Set<string>
): { key: string; reason?: undefined } | { key: null; reason: BypassReason } {
  const no = (reason: BypassReason) => ({ key: null, reason }) as const;
  if (allow.size === 0 || request.method !== 'GET') return no('none');
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port !== '')
    return no('host');
  const host = url.hostname;
  if (host !== host.toLowerCase() || host.endsWith('.')) return no('host');
  if (!allow.has(ALL_HOSTS) && !allow.has(host)) return no('none');
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) || !host.includes('.')) return no('host');
  const h = request.headers;
  for (const name of [
    'authorization',
    'x-forwarded-host',
    'forwarded',
    'x-original-host',
    'x-store-domain',
    'rsc',
    'next-action',
    'next-router-prefetch',
    'next-router-state-tree',
  ])
    if (h.has(name)) return no('header');
  if (!acceptsHtmlDocument(h.get('accept'))) return no('none');
  const path = url.pathname;
  const urlLocale = urlLocaleOf(path);
  if (url.search !== '') {
    // Filters, paging, preview and look params bypass; click-tracking params are ignored on every path.
    if (url.search.length > 600) return no('query');
    for (const k of url.searchParams.keys()) if (!TRACKING_PARAM.test(k)) return no('query');
  }
  // The language cookie, the consent cookie (its value is part of the key) and PostHog's cookie; any other cookie bypasses.
  const cookies = edgeCookieClass(h.get('cookie'));
  if (!cookies) return no('cookie');
  const lang = cookies.lang;
  const rest = urlLocale ? path.slice(urlLocale.length + 1) || '/' : path;
  if (
    !SAFE_PATH.test(path) ||
    path.length > 200 ||
    path.includes('//') ||
    path.includes('..') ||
    BYPASS_PATH.test(rest)
  )
    return no('path');
  // On a `/ar|/en` path the URL decides the language and the cookie is not part of the page (LOCALE-PATHS-1).
  // `__edge=store` keeps this layer's entries apart from the demo layer's in the SAME `caches.default` (Ruling STORE-EDGE-3):
  // the two used to write the same key for a demo host, each read the other's copy as a miss and overwrote it, so the
  // demo layer never hit and this one hit only every other time (measured on storedemo-souq.ebda.app/ar, 2026-11-09).
  // The consent variant is part of the key only when a consent cookie is present: no cookie keeps the key it always had.
  const consent = cookies.consent === 'n' ? '' : `&__consent=${cookies.consent}`;
  return {
    key: `https://${host}${path}?__edge=store${lang && !urlLocale ? `&__lang=${lang}` : ''}${consent}`,
  };
}

/**
 * The request the page is rendered from: the visitor's, minus click-tracking parameters, and with a CANONICAL cookie header
 * (language + a canonical consent), so a stored copy carries nothing of the visitor that caused the render (not their consent
 * timestamp, not their PostHog id).
 */
function renderRequest(request: Request): Request {
  const url = new URL(request.url);
  const cookie = request.headers.get('cookie');
  if (url.search === '' && cookie === null) return request;
  url.search = '';
  const headers = new Headers(request.headers);
  const canonical =
    cookie === null
      ? null
      : canonicalEdgeCookie(edgeCookieClass(cookie) ?? { lang: '', consent: 'n' });
  if (canonical) headers.set('cookie', canonical);
  else headers.delete('cookie');
  return new Request(url.toString(), new Request(request, { headers }));
}

/** The epoch keys a storefront purge tag invalidates. Unmapped tags invalidate everything (`all`). */
export function epochKeysForTag(tag: string): string[] {
  const m = /^([a-z-]+):(.+)$/.exec(tag);
  if (!m) return ['all'];
  const [, kind, value] = m;
  if (
    // `pages` and `shipping` name one store's id too: unlisted, they invalidated EVERY store's pages.
    ['products', 'categories', 'bundles', 'layout', 'pwa', 'blog', 'pages', 'shipping'].includes(
      kind
    ) &&
    /^[\w-]{8,64}$/.test(value)
  )
    // Ruling RESOLVE-SWR-2: `store/<id>` = the store record itself changed (the remembered store lookup checks this one);
    // a catalogue or blog write changes pages, never the lookup.
    return ['layout', 'pwa'].includes(kind) ? [`id/${value}`, `store/${value}`] : [`id/${value}`];
  const label = value.toLowerCase().replace(/^www\./, '');
  // A free store host exists under every accepted suffix (Ruling DOMAINS-1): bump the epoch of each, so a purge reaches
  // a copy cached under either the canonical or the transition host.
  if (kind === 'store-domain' && /^[a-z0-9.-]{1,253}$/.test(label)) {
    const own = storeSuffixes().find(s => label.endsWith(s));
    return own
      ? storeSuffixes().map(s => `host/${label.slice(0, -own.length)}${s}`)
      : [`host/${label}`];
  }
  if (kind === 'store-slug' && /^[a-z0-9-]{1,63}$/.test(label))
    return storeSuffixes().map(s => `host/${label}${s}`);
  return ['all'];
}

const epochObject = (key: string) => `html-epoch/${key}`;

/** How long an isolate trusts an epoch it read (residual 3 in the header; the NZ-D3 window). */
export const EPOCH_MEMO_MS = 2_000;
const epochMemo = new Map<string, { v: number; until: number }>();

/**
 * BUNDLE BOUNDARY (STORE-EDGE-4, belt and braces): a bundle's sale window starting or ending is not a write, so no purge
 * fires by itself; the API schedules one (storefront-bundle-boundary job) AND publishes the store's NEXT boundary here as the
 * tag `bundle-boundary:<storeId>:<epochMs>`. An entry rendered before that instant is not served at or after it, even if the
 * scheduled purge never ran: a cached page's life is capped at the store's next bundle boundary.
 */
const BOUNDARY_TAG = /^bundle-boundary:([\w-]{8,64}):(\d{10,15})$/;
const boundaryKey = (storeId: string) => `boundary/${storeId}`;

/**
 * R2 refuses a second write to the SAME object while one is in flight (error 10058, "Reduce your concurrent request rate
 * for the same object"). A burst of purges for one store writes the same epoch keys at once (Sentry EBDA-WEB-2, 13 events
 * in one hour), so writes are coalesced per key inside an isolate and a 10058 is retried a few times with jitter.
 */
const EPOCH_PUT_BACKOFF_MS = [100, 250, 450];
const isRateLimited = (e: unknown): boolean =>
  /\(10058\)|concurrent request rate for the same object/i.test(
    e instanceof Error ? e.message : String(e)
  );
interface PutState {
  want: number;
  r2: R2Like;
  run: Promise<void>;
  /** When the write started: an entry older than {@link EPOCH_PUT_STALE_MS} is taken over (its runtime may have cancelled it). */
  startedAt: number;
  /** Set when a newer entry took over: this writer sends nothing more. */
  abandoned: boolean;
}
/** An in-flight entry this old is presumed dead (a cancelled request leaves it behind): a fresh write starts. */
const EPOCH_PUT_STALE_MS = 5_000;
/** In-flight writes, ONE map per isolate keyed by the R2 object key: production builds a fresh R2 wrapper per request. */
const putStates = new Map<string, PutState>();
type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = ms => new Promise(r => setTimeout(r, ms));
/** The longest one caller waits for its epoch to land; after that it fails and the API's durable purge retry takes over. */
const EPOCH_PUT_MAX_WAIT_MS = 1_000;

/** Retries a 10058; the value is re-read before EVERY attempt so a retry never re-sends a value older than the wanted max. */
async function putWithRetry(state: PutState, key: string, sleep: Sleep): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    if (state.abandoned) return state.want;
    const v = state.want;
    try {
      await state.r2.put(epochObject(key), String(v));
      return v;
    } catch (e) {
      const wait = EPOCH_PUT_BACKOFF_MS[attempt];
      if (!isRateLimited(e) || wait === undefined) throw e;
      await sleep(wait / 2 + Math.random() * (wait / 2));
    }
  }
}

/**
 * One in-flight write per key per isolate. Callers during a write only raise (`max`) or replace (`latest`) the wanted
 * value; the writer loops until what it stored equals the wanted value, so a caller's own value is stored (or a larger one)
 * when its promise resolves and the epoch never goes backwards. A failure rejects every caller waiting; a caller waits at
 * most `maxWait` ms.
 */
function putCoalesced(
  r2: R2Like,
  key: string,
  value: number,
  mode: 'max' | 'latest',
  sleep: Sleep,
  maxWait: number,
  waitUntil?: (p: Promise<unknown>) => void
): Promise<void> {
  let state = putStates.get(key);
  const now = Date.now();
  if (state && now - state.startedAt <= EPOCH_PUT_STALE_MS) {
    state.want = mode === 'max' ? Math.max(state.want, value) : value;
    state.r2 = r2;
  } else {
    // No entry, or one so old its request was probably cancelled: start a fresh write that keeps the larger wanted value.
    const old = state;
    if (old) old.abandoned = true;
    const fresh: PutState = {
      want: old && mode === 'max' ? Math.max(old.want, value) : value,
      r2,
      startedAt: now,
      abandoned: false,
      run: Promise.resolve(),
    };
    fresh.run = (async () => {
      try {
        for (let done = -1; done !== fresh.want; ) done = await putWithRetry(fresh, key, sleep);
      } finally {
        // only our own entry: a takeover may already have replaced it
        if (putStates.get(key) === fresh) putStates.delete(key);
      }
    })();
    putStates.set(key, (state = fresh));
    // The write belongs to the isolate, not to the request that started it: the runtime keeps it alive after that request
    // answers or hits its cap. Its failure reaches callers through `run`, never as an unhandled rejection.
    waitUntil?.(fresh.run.catch(() => {}));
  }
  const run = state.run;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('epoch write still pending')), maxWait);
  });
  return Promise.race([run, limit]).finally(() => clearTimeout(timer));
}

/** Record a purge: after this, no page rendered before `now` is served for these tags' stores. */
export async function bumpEpochs(
  r2: R2Like,
  tags: string[],
  now: number,
  sleep: Sleep = realSleep,
  maxWait = EPOCH_PUT_MAX_WAIT_MS,
  waitUntil?: (p: Promise<unknown>) => void
): Promise<void> {
  const boundaries: Array<[string, string]> = [];
  const plain: string[] = [];
  for (const t of tags) {
    const b = BOUNDARY_TAG.exec(t);
    if (b) boundaries.push([b[1], b[2]]);
    else plain.push(t);
  }
  if (boundaries.length) {
    epochMemo.clear();
    try {
      await Promise.all(
        boundaries.map(([id, ms]) =>
          putCoalesced(r2, boundaryKey(id), Number(ms), 'latest', sleep, maxWait, waitUntil)
        )
      );
    } finally {
      epochMemo.clear();
    }
  }
  if (plain.length === 0) return;
  const keys = new Set(plain.flatMap(epochKeysForTag));
  // This isolate forgets before and after, so it never serves its own pre-purge copy.
  epochMemo.clear();
  try {
    await Promise.all(
      [...keys].map(k => putCoalesced(r2, k, now, 'max', sleep, maxWait, waitUntil))
    );
  } finally {
    epochMemo.clear();
  }
}

async function readEpoch(r2: R2Like, key: string, now: number): Promise<number> {
  const known = epochMemo.get(key);
  if (known && known.until > now) return known.v;
  const o = await r2.get(epochObject(key));
  const v = o ? Number(await o.text()) : 0;
  if (Number.isFinite(v)) {
    if (epochMemo.size > 5_000) epochMemo.clear();
    epochMemo.set(key, { v, until: now + EPOCH_MEMO_MS });
  }
  return v;
}

/**
 * True when no purge newer than `meta.at` exists for this entry. Any read error or junk value = false.
 *
 * A page rendered within {@link PURGE_SETTLE_MS} AFTER a purge may have been built from an API answer that still lagged
 * behind the write (KV is eventually consistent), so its life ends when that window does: it is served meanwhile (no extra
 * cold renders during a burst of saves) and rendered again after it, never kept for the 6 h stale window.
 */
export async function isEntryCurrent(r2: R2Like, meta: Meta, now = Date.now()): Promise<boolean> {
  const keys = ['all', `host/${meta.host}`, `id/${meta.id}`];
  const [state, boundary] = await Promise.all([
    purgeState(r2, keys, meta.at, now),
    readEpoch(r2, boundaryKey(meta.id), now).catch(() => NaN),
  ]);
  if (state !== 'current' || !Number.isFinite(boundary)) return false;
  // The same epochs `purgeState` just read (memoised: no second R2 read).
  const purges = await Promise.all(keys.map(k => readEpoch(r2, k, now).catch(() => NaN)));
  if (purges.some(p => p > 0 && meta.at < p + PURGE_SETTLE_MS && p + PURGE_SETTLE_MS <= now))
    return false;
  // Bundle boundary cap: a boundary crossed since this copy's render began ends its life.
  return !(boundary > 0 && meta.at < boundary && boundary <= now);
}

/**
 * Was anything under `keys` purged since `at`? Tells a purge (`purged`) apart from an unreadable epoch store (`unknown`), so
 * the store resolver can keep serving a seconds-old memory copy through an R2 outage (Ruling RESOLVE-BULLETPROOF-1).
 */
async function purgeState(
  r2: R2Like,
  keys: string[],
  at: number,
  now: number
): Promise<'current' | 'purged' | 'unknown'> {
  let stamps: number[];
  try {
    stamps = await Promise.all(keys.map(k => readEpoch(r2, k, now)));
  } catch {
    return 'unknown';
  }
  if (!stamps.every(Number.isFinite)) return 'unknown';
  // 1 s of margin for clock skew between the Worker that rendered and the one that purged.
  return stamps.every(s => s < at - 1000) ? 'current' : 'purged';
}

/**
 * A lookup read this soon after a purge may still carry the old answer, so it is never used past its normal 60 s. The API
 * has two copies in a row that can lag in another data centre: the store directory (60 s), from which the lookup answer
 * (120 s) may be filled at the last moment. Together about 180 s; 300 s leaves room for slow KV and clock skew.
 */
const PURGE_SETTLE_MS = 300_000;

/**
 * State of a remembered store LOOKUP (Ruling RESOLVE-SWR-2): purged by `all`, the host and `store/<id>`. It holds no
 * product, price or stock, so catalogue purges and bundle boundaries do not apply; stored PAGES use {@link isEntryCurrent}.
 */
export async function lookupEpochState(
  r2: R2Like,
  meta: Meta,
  now = Date.now()
): Promise<'current' | 'purged' | 'unknown'> {
  return purgeState(r2, ['all', `host/${meta.host}`, `store/${meta.id}`], meta.at, now);
}

/**
 * May a lookup past its normal 60 s still be used at once, while it is refreshed? For {@link STORE_EDGE_STALE_S}, ONE window
 * shared with the page stored from it: that page ends 6 h after the LOOKUP was read, so a lost purge never costs 6 h + 6 h.
 * Any doubt = no.
 */
export async function mayServeStaleLookup(r2: R2Like, meta: Meta, now: number): Promise<boolean> {
  const age = now - meta.at;
  if (age < 0 || age >= STORE_EDGE_STALE_S * 1000) return false;
  return (
    (await lookupEpochState(r2, { ...meta, at: meta.at - PURGE_SETTLE_MS }, now)) === 'current'
  );
}

/** The R2 object of a remembered store lookup (written by src/lib/store-resolve-cache.ts). */
export const lookupObject = (key: string) => `resolve-lkg/${key}`;

/** The key the page's own lookup uses (middleware.ts): the canonical free address, or the custom domain. */
function lookupKeyOf(host: string | null): string | null {
  const parsed = parseStoreHost(host);
  if (parsed.kind === 'subdomain') return storeHost(parsed.slug);
  return parsed.kind === 'custom' ? parsed.hostname.replace(/^www\./, '') : null;
}

/**
 * The read time of the lookup a render that starts NOW may be built from. Read BEFORE the render: the render uses this copy
 * or a newer one (store-resolve-cache.ts never stretches a copy that is not the stored one), while a read during the render
 * could already see its refresh. No copy, or one the render may not use (too old, purged) = it asks the API: `now`.
 * Unreadable = the oldest lookup a render may use, so that page is not served again. A stamp from a clock that runs ahead never counts as later than `now`.
 * Only the copy is waited for; the purge check (`at`) runs beside the render.
 */
async function lookupReadAt(
  r2: R2Like,
  host: string,
  now: number
): Promise<{ at: Promise<number> }> {
  const is = (at: number) => ({ at: Promise.resolve(at) });
  const key = lookupKeyOf(host);
  if (!key) return is(now);
  try {
    const stored = await r2.get(lookupObject(key));
    if (!stored) return is(now);
    const copy = JSON.parse(await stored.text()) as {
      at?: unknown;
      value?: { data?: { store?: { id?: unknown } } } | null;
    };
    const { at, value } = copy;
    if (typeof at !== 'number' || !value || now - at >= STORE_EDGE_STALE_S * 1000) return is(now);
    if (now - at < LOOKUP_FRESH_S * 1000) return is(Math.min(at, now));
    const id = String(value.data?.store?.id ?? '-');
    const state = lookupEpochState(r2, { at: at - PURGE_SETTLE_MS, host: key, id }, now);
    return { at: state.then(s => (s === 'purged' ? now : at)) };
  } catch {
    return is(now - STORE_EDGE_STALE_S * 1000);
  }
}

/**
 * A `fetch` for the two edge checks of a shop ({@link storeVerdict}, `isDemoStoreHost`): answers the store lookup from the
 * remembered copy when that may still be used, else asks the API. Without it the language redirect of `/` and the first
 * stored page after a quiet hour wait for the API although the page itself does not.
 */
export function rememberedResolve(
  r2: R2Like | undefined,
  ask: typeof fetch = fetch,
  now: () => number = Date.now
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = lookupKeyOf(new Headers(init?.headers).get('x-store-domain'));
    if (r2 && key && String(input).endsWith('/public/store/resolve')) {
      try {
        const stored = await r2.get(lookupObject(key));
        const copy = stored
          ? (JSON.parse(await stored.text()) as {
              at?: unknown;
              value?: { data?: { store?: { id?: unknown } } } | null;
            })
          : null;
        const id = copy?.value?.data?.store?.id;
        if (
          typeof copy?.at === 'number' &&
          typeof id === 'string' &&
          (await mayServeStaleLookup(r2, { at: copy.at, host: key, id }, now()))
        )
          return Response.json(copy.value);
      } catch {
        // unreadable copy: ask the API
      }
    }
    return ask(input, init);
  }) as typeof fetch;
}

/** Test seam. */
export function resetEpochMemo(): void {
  epochMemo.clear();
}

function clientCopy(
  res: Response,
  state: string,
  request: Request,
  urlLocale: UrlLocale
): Response {
  // A stored page is served to many visitors: each response gets its own CSP nonce (Ruling CSP-WEB-1).
  const out =
    state === 'MISS' ? new Response(res.body, res) : renewNonce(new Response(res.body, res));
  out.headers.set('Cache-Control', 'private, no-store');
  out.headers.set('x-store-edge', state);
  out.headers.delete('vary');
  out.headers.delete(META);
  // A shared copy never carries a cookie; the URL's language is re-issued to a visitor whose cookie differs.
  if (state !== 'MISS') reissueLangCookie(out, request, urlLocale);
  return out;
}

/** Read `copy` to its end, then put it only if the render `rendered` took no fallback (Ruling RENDER-COMPLETE-1). */
async function storeIfComplete(
  cache: Pick<Cache, 'put'>,
  key: string,
  copy: Response,
  rendered: Response,
  onSkipped?: () => void,
  onStoring?: () => void
): Promise<void> {
  const body = await copy.arrayBuffer();
  if (!renderWasComplete(rendered)) {
    onSkipped?.(); // a masked counter (no host, no path): how often a page goes unstored
    return;
  }
  onStoring?.();
  await cache.put(
    key,
    new Response(body, { status: copy.status, statusText: copy.statusText, headers: copy.headers })
  );
}

/** Per-isolate single flight: the stored template a running fill will produce (null = not storable). */
const inFlight = new Map<string, Promise<Response | null>>();

async function fill(
  key: string,
  request: Request,
  ctx: Ctx,
  origin: Origin,
  deps: StoreEdgeDeps,
  urlLocale: UrlLocale,
  /** The visitor waits on this render (counts MISS); a background refresh behind a STALE answer already counted its request. */
  countMiss = false
): Promise<Response> {
  const running = inFlight.get(key);
  if (running) {
    const template = await running.catch(() => null);
    if (template)
      return carryCompleteness(
        template,
        clientCopy(template.clone(), 'COALESCED', request, urlLocale)
      );
    return origin(request);
  }
  let settle: (t: Response | null) => void = () => {};
  inFlight.set(
    key,
    new Promise<Response | null>(r => {
      settle = r;
    })
  );
  try {
    const host = new URL(key).hostname;
    const startedAt = deps.now();
    const lookup = deps.r2 ? await lookupReadAt(deps.r2, host, startedAt) : { at: startedAt };
    // The resolver verdict runs in parallel with the render and gates the store.
    const verdict = deps.verdict(host).catch((): StoreVerdict => ({ ok: false }));
    const res = await origin(renderRequest(request));
    const v = await verdict;
    // A page the app itself marks `private` / `no-store` (the guest order link, a canvas preview, a demo look) is never stored,
    // whatever its path: the Cache-Control is the page's own statement that it is not shareable.
    if (!isStorableHtml(res, urlLocale) || isExplicitlyUncacheable(res) || !v.ok || !v.id) {
      settle(null);
      // A redirect (e.g. an unprefixed URL to its `/ar|/en` page) was computed from the request WITHOUT the click-tracking
      // parameters; the visitor must keep them, so that one request is asked again as it was sent.
      if (res.status >= 300 && res.status < 400 && new URL(request.url).search !== '') {
        void res.body?.cancel().catch(() => {});
        return origin(request);
      }
      return res;
    }
    const lookupAt = await lookup.at;
    const stored = new Response(res.clone().body, res);
    stored.headers.delete('set-cookie');
    stored.headers.set(
      META,
      JSON.stringify({ at: startedAt, host, id: v.id, lookupAt } satisfies Meta)
    );
    stored.headers.set('Cache-Control', `public, max-age=${STORE_EDGE_STALE_S}`);
    stored.headers.delete('vary');
    const template = carryCompleteness(res, stored.clone());
    settle(template);
    // Ruling RENDER-COMPLETE-1: the page streams, so whether it fell back anywhere is known only once its body has been read to
    // the end. Store after that, and only a complete render; an incomplete one leaves any stored copy exactly as it was.
    ctx.waitUntil(
      // One request, one counted outcome: MISS once the render proved complete, UNSTORED when it did not (never both).
      storeIfComplete(
        deps.cache,
        key,
        stored,
        res,
        () => note(deps, 'UNSTORED', 'incomplete-render'),
        () => countMiss && note(deps, 'MISS')
      ).catch(() => {})
    );
    return carryCompleteness(res, clientCopy(res, 'MISS', request, urlLocale));
  } catch (err) {
    settle(null);
    throw err;
  } finally {
    inFlight.delete(key);
  }
}

/** Serve `request` through the store HTML edge cache; falls through to `origin` when not eligible. */
export async function serveStoreEdge(
  request: Request,
  ctx: Ctx,
  origin: Origin,
  deps: StoreEdgeDeps
): Promise<Response> {
  const decision = deps.build
    ? storeEdgeDecision(request, deps.allow)
    : { key: null, reason: 'none' as const };
  const requestKey = decision.key;
  if (!requestKey || !deps.build || !deps.r2) {
    if (decision.reason && decision.reason !== 'none') note(deps, 'BYPASS', decision.reason);
    return origin(request);
  }
  const key = buildScopedKey(requestKey, deps.build);
  const urlLocale = urlLocaleOf(new URL(request.url).pathname);
  try {
    const hit = await deps.cache.match(key);
    const raw = hit?.headers.get(META);
    if (hit && raw) {
      const meta = JSON.parse(raw) as Meta;
      const now = deps.now();
      const age = (now - meta.at) / 1000;
      // Ruling RESOLVE-SWR-2: the 6 h count from the store lookup, which may be older than the render
      const readAge = (now - (meta.lookupAt ?? meta.at)) / 1000;
      if (age >= 0 && readAge < STORE_EDGE_STALE_S && (await isEntryCurrent(deps.r2, meta, now))) {
        if (age >= STORE_EDGE_FRESH_S) {
          ctx.waitUntil(fill(key, request, ctx, origin, deps, urlLocale).catch(() => {}));
          note(deps, 'STALE');
          return clientCopy(hit, 'STALE', request, urlLocale);
        }
        note(deps, 'HIT');
        return clientCopy(hit, 'HIT', request, urlLocale);
      }
    }
  } catch {
    // cache or epoch store unavailable: render normally
  }
  const res = await fill(key, request, ctx, origin, deps, urlLocale, true);
  // MISS / COALESCED = rendered for the cache; no state header = rendered but not storable (non-200, store not active).
  // A MISS is counted by `fill` once the streamed body has been read (complete = MISS, incomplete = UNSTORED).
  const state = res.headers.get('x-store-edge') ?? 'UNSTORED';
  if (state !== 'MISS') note(deps, state);
  return res;
}

/** One counted outcome for the hit-ratio dashboard (COST-LIMITS-1216); never throws, never waits. */
function note(deps: StoreEdgeDeps, state: string, reason = ''): void {
  try {
    deps.count?.(state, reason);
  } catch {
    // a counter must never cost a page
  }
}

const verdicts = new Map<string, { v: StoreVerdict; until: number; at: number }>();
/**
 * Ruling RESOLVE-BULLETPROOF-1: on a 429/5xx/network error the last verdict is kept, but only while the last DEFINITIVE
 * answer is younger than this; after that the verdict fails closed, so an outage cannot extend it forever.
 */
export const VERDICT_STALE_MAX_MS = 10 * 60_000;
const MISSED_DEADLINE_MEMORY_MS = 5_000;

/** The API resolver's verdict for a store host: active store + its id. Fails closed; remembered 60 s per isolate. */
export async function storeVerdict(
  host: string,
  apiUrl: string,
  fetcher: typeof fetch = fetch,
  now = Date.now()
): Promise<StoreVerdict> {
  const known = verdicts.get(host);
  if (known && known.until > now) return known.v;
  let v: StoreVerdict = { ok: false };
  let ttl = 60_000;
  try {
    // A lookup that never answers is "could not ask" (the catch below), never an unbounded wait for the page or the redirect.
    const res = await withEdgeDeadline(
      Promise.resolve(
        fetcher(`${apiUrl}/public/store/resolve`, {
          headers: { 'x-store-domain': host },
        })
      )
    );
    // Ruling RESOLVE-BULLETPROOF-1: a 429/5xx is "could not ask", not "not a store": keep the last verdict.
    if (known && !res.ok && res.status !== 404 && now - known.at < VERDICT_STALE_MAX_MS) {
      // an outage never extends a remembered MISS (row 3735 review): only a real 404 is a miss; the lookup erred, so it stays "unknown"
      const kept: StoreVerdict = known.v.miss ? { ok: false } : known.v;
      verdicts.set(host, { v: kept, until: now + 60_000, at: known.at });
      return kept;
    }
    if (!res.ok && res.status !== 404) {
      verdicts.set(host, { v, until: now + 60_000, at: known?.at ?? 0 });
      return v;
    }
    if (res.status === 404) {
      noteDefinitiveMiss(host, now); // QA-90: the render path reuses this (never for 429/5xx)
      v = { ok: false, miss: true };
      // Never keep a verdict longer than its definitive-miss proof.
      ttl = MISS_MEMO_TTL_MS;
    }
    if (res.ok) {
      const store = (
        (await withEdgeDeadline(res.json())) as {
          data?: {
            store?: {
              id?: unknown;
              status?: unknown;
              isDemo?: unknown;
              settings?: { defaultLanguage?: unknown } | null;
            };
          };
        }
      )?.data?.store;
      if (store?.status === 'active' && typeof store.id === 'string' && store.id)
        v = {
          ok: true,
          id: store.id,
          defaultLanguage: resolveDefaultLanguage(store.settings?.defaultLanguage),
        };
    }
  } catch (err) {
    // A missed deadline (a cold API can take 3-8 s) is remembered briefly, so the next page asks again; a real "not ok" keeps 60 s.
    const memory = err instanceof EdgeDeadlineError ? MISSED_DEADLINE_MEMORY_MS : 60_000;
    if (known && now - known.at < VERDICT_STALE_MAX_MS) {
      const kept: StoreVerdict = known.v.miss ? { ok: false } : known.v;
      verdicts.set(host, { v: kept, until: now + memory, at: known.at });
      return kept;
    }
    verdicts.set(host, { v: { ok: false }, until: now + memory, at: known?.at ?? 0 });
    return { ok: false };
  }
  verdicts.set(host, { v, until: now + ttl, at: now });
  return v;
}

/** Test seam. */
export function resetStoreVerdicts(): void {
  verdicts.clear();
}
