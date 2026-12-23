/**
 * Cloudflare Workers entry point — wraps the OpenNext-generated Next.js
 * fetch handler with `@sentry/cloudflare` so SSR / RSC errors are captured
 * on the Workers target.
 *
 * WHY THIS FILE EXISTS: the standard `@sentry/nextjs` server SDK (used on
 * Vercel via instrumentation.ts + sentry.server.config.ts) can't run on
 * Workers, and `scripts/cf-build.sh` moves `instrumentation.ts` aside for
 * every Cloudflare build anyway (see that script + docs/migration/
 * cloudflare-preview-workers.md — an unrelated upstream @opennextjs/cloudflare
 * tracing bug, independent of Sentry). So SSR Sentry on the CF target has to
 * be wired at the Worker layer instead, using the Workers-native SDK.
 *
 * PATTERN SOURCE (verified 2026-07-02, not guessed from memory):
 * - Sentry's official Cloudflare Workers setup — `Sentry.withSentry(optionsFn,
 *   handler)` — https://docs.sentry.io/platforms/javascript/guides/cloudflare/
 * - OpenNext's "Custom Worker" howto for re-using the generated fetch handler
 *   — https://opennext.js.org/cloudflare/howtos/custom-worker
 * - Sentry's Next.js-on-Cloudflare deploy notes (nodejs_compat + compatibility
 *   date >= 2025-08-16 for `https.request`) —
 *   https://docs.sentry.io/platforms/javascript/guides/cloudflare/frameworks/nextjs/
 *
 * NO-OP WHEN UNCONFIGURED: `env.SENTRY_DSN` is read INSIDE the options
 * callback (per-request Workers env — never module-scope `process.env`, see
 * feedback-workers-no-module-env-secrets.md), and the Sentry SDK itself
 * no-ops cleanly whenever `dsn` is falsy (same contract every other Sentry
 * config in this repo relies on). A preview/unconfigured deploy with no
 * SENTRY_DSN var still builds and serves traffic normally.
 *
 * OPENNEXT_CACHE=true (live since 2026-07-12): the generated worker also
 * exports `DOQueueHandler` / `DOShardedTagCache` (Durable Objects for the R2
 * cache + tag cache). Those are re-exported by the GENERATED wrapper entry
 * `cache-worker-entry.ts` (emitted by scripts/cf-setup-local.sh, which then
 * points wrangler `main` at the wrapper instead of this file) — this file
 * stays DO-free so the cache-off configuration keeps working unchanged.
 */

// @ts-expect-error — `.open-next/worker.js` is generated at build time by
// `scripts/cf-build.sh` (@opennextjs/cloudflare); it doesn't exist in the
// repo or in a plain `tsc` typecheck, only inside an actual CF build.
import { default as nextHandler } from './.open-next/worker.js';
import * as Sentry from '@sentry/cloudflare';
import {
  BRAND,
  formFieldRedirect,
  healthResponse,
  isHealthRequest,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
} from '@ebda/shared';
import { companyHostRoute } from './company-host-route';
import { legacyStoreRedirectStatus, legacyStoreRedirectTarget, parseStoreHost } from '@ebda/shared';
import { edgeLocaleRedirect, type RedirectCache } from './locale-redirect-edge';
import { missingStoreDocument, withLocalized404 } from './localized-404-edge';
import { DEMO_EDGE_API_URL, isDemoStoreHost, serveDemoEdge } from './demo-edge-cache';
import { edgeBuildId } from './edge-build-id';
import { isRecentDefinitiveMiss } from './resolve-miss-memo';
import { edgeStatsCounter, type EdgeStatsDataset } from './edge-stats';
import {
  bumpEpochs,
  edgeAllowlistFromEnv,
  rememberedResolve,
  serveStoreEdge,
  storeVerdict,
  type R2Like,
} from './store-edge-cache';
import { withHostSecurityHeaders } from './host-security-headers';
import { installApiFetchForwarding, withClientAddress } from './ssr-client-address';
import { shouldWatchReads, trackRender } from './render-completeness';
import { runTimed, timePhase, timedR2, withServerTiming } from './request-timing';

// Ruling RL-SSR-IP-6: server-side fetches to the API carry the shopper's signed address (ssr-client-address.ts).
installApiFetchForwarding(new URL(DEMO_EDGE_API_URL).origin);

interface WorkerEnv {
  /** Server-side Sentry DSN for this Worker. Set via `wrangler deploy --var
   * SENTRY_DSN:<value>` in .github/workflows/cf-web-deploy.yml, sourced from the
   * SAME `NEXT_PUBLIC_SENTRY_DSN_WEB` GitHub repo variable already used for
   * client Sentry (the DSN isn't a secret — it's already shipped in the
   * browser bundle). Absent entirely on unconfigured/preview deploys. */
  SENTRY_DSN?: string;
  CF_ENV_NAME?: string;
  /** Rulings STORE-EDGE-1/-2: `all` or exact store hosts whose HTML may be served from the edge cache. Empty/unset = nobody.
   * The deploy passes `all` unless the repo variable says otherwise (cf-web-deploy.yml). */
  STOREFRONT_HTML_EDGE_HOSTS?: string;
  /** One-step off switch (Ruling STORE-EDGE-2): the Worker secret `1` turns the store HTML edge cache off at once. */
  STOREFRONT_HTML_EDGE_OFF?: string;
  /** Ruling DOMAINS-1: `true` = a free store host under a non-canonical suffix 301s to the canonical one. Default off. */
  LEGACY_STORE_HOST_REDIRECT?: string;
  /** The OpenNext incremental-cache bucket; the purge epochs live under `html-epoch/`. */
  NEXT_INC_CACHE_R2_BUCKET?: R2Like;
  /** Shared with the API (cache purges); also signs the shopper address forwarded to the API (Ruling RL-SSR-IP-6). */
  REVALIDATE_SECRET?: string;
  /** The Worker version (wrangler `version_metadata`): `/health` reports its id, and both HTML edge caches key by it
   * so a copy rendered by one build is never served by another (Ruling EDGE-BUILD-1). */
  CF_VERSION_METADATA?: { id?: unknown } | null;
  /** Analytics Engine dataset for the edge-cache hit-ratio counters (COST-LIMITS-1216); unbound = no counting. */
  EDGE_STATS?: EdgeStatsDataset;
  [key: string]: unknown;
}

let warnedNoBuildId = false;
/** Once per isolate: without a version id every storefront page renders live (slow, never wrong). */
function warnNoBuildId(): void {
  if (warnedNoBuildId) return;
  warnedNoBuildId = true;
  console.error(
    'edge HTML cache OFF: CF_VERSION_METADATA.id is missing or malformed (Ruling EDGE-BUILD-1); check version_metadata in the generated wrangler.jsonc'
  );
}

/**
 * Ebda COMPANY-page carve-out (2026-07-09).
 *
 * `ebda.app` / `ebda.app` are the Ebda *company* umbrella page —
 * a separate static site hosted on Cloudflare Pages (`ebda-marketing`).
 * But this storefront Worker owns the WHOLE `ebda.app` zone via the SaaS
 * wildcard catch-all route (needed for `ebda.app` + every merchant
 * custom hostname), and Worker routes take priority over Pages custom domains —
 * so the apex would otherwise render the storefront platform landing.
 *
 * Fix: intercept the company hosts here, BEFORE the Next handler. The `www`
 * variant 301-redirects to the bare apex so there is a single canonical host
 * (no duplicate-content across `ebda.app` + `ebda.app`); the apex
 * reverse-proxies to the Pages company site (URL stays `ebda.app`; content
 * comes from Pages, including its `/api/demo-request` Function). Everything else —
 * `ebda.app`, merchant domains, `/<slug>` — falls through to Next
 * completely unchanged. The Pages origin is a different zone, so the proxied
 * subrequest never re-enters this Worker (no loop).
 */
const baseHandler = {
  fetch(request: Request, env: WorkerEnv, ctx: unknown): Promise<Response> {
    // Ruling HSTS-HOST-CLASS-1: the LAST layer on every response this Worker returns (pages, redirects, route handlers,
    // 404s, health, the company proxy), so the HSTS value is the host-class one and appears once.
    // Ruling WEB-TTFB-TIMING-1: the phases this request waited for, in the Server-Timing header of an HTML response.
    return runTimed(() =>
      withClientAddress(request, env.REVALIDATE_SECRET, () =>
        handleRequest(request, env, ctx)
      ).then(res => withServerTiming(withHostSecurityHeaders(res, request.url)))
    );
  },
};

async function handleRequest(request: Request, env: WorkerEnv, ctx: unknown): Promise<Response> {
  // GET /health: commit + deploymentId, answered before Next (Ruling HEALTH-ALL-1).
  if (isHealthRequest(request)) return healthResponse('web', env, request.method);
  const { hostname, pathname, search } = new URL(request.url);
  const route = companyHostRoute(hostname, pathname, search);
  if (route.kind === 'proxy') {
    // `new Request(url, request)` copies method/headers/body; the outbound
    // Host is derived from the proxy origin so Pages serves the company site.
    return fetch(new Request(route.origin + pathname + search, request));
  }
  // Addresses are tidied first; the middleware applies the same rule to the same paths.
  const tidied = /^\/(api|_next)\//.test(pathname)
    ? null
    : formFieldRedirect({
        method: request.method,
        url: request.url,
        nextUrl: { pathname, search },
      });
  if (tidied) return tidied;
  if (route.kind === 'redirect') {
    return Response.redirect(route.location, route.status);
  }
  // A free store host on the OLD base domain (flag-gated, GET/HEAD, never machine paths): 301 to the canonical host before
  // any render or edge-cache read (Ruling DOMAINS-1).
  const legacyStatus = legacyStoreRedirectStatus(env as Record<string, string | undefined>);
  const legacyCandidate = legacyStoreRedirectTarget({
    host: hostname,
    pathname,
    search,
    method: request.method,
    enabled: legacyStatus !== null,
  });
  // The edge checks of a shop read the lookup the pages remember before they ask the API (Ruling RESOLVE-SWR-2).
  const r2 = timedR2(env.NEXT_INC_CACHE_R2_BUCKET);
  const lookup = rememberedResolve(r2);
  // G8 / row 3303: a host nobody owns used to cost TWO round trips, a 302 to the new base and then the 404 there. Ask the
  // resolver first: only a DEFINITIVE 404 ("no store owns this host") skips the redirect, and the request then renders the
  // ordinary 404 right here. A found store, a 429/5xx, a timeout or any doubt keeps the redirect exactly as before.
  let legacy = legacyCandidate;
  if (legacy) {
    const verdict = await storeVerdict(hostname, DEMO_EDGE_API_URL, lookup).catch(() => undefined);
    // the verdict itself carries the miss; the memo (same 10 s) is the fallback signal, and the only one the middleware can read
    if (verdict?.miss === true || isRecentDefinitiveMiss(hostname)) legacy = null;
  }
  if (legacy) {
    // 302 (`LEGACY_STORE_HOST_REDIRECT=temporary`, week one) is not cached by browsers; 301 (`true`) is permanent.
    return new Response(null, {
      status: legacyStatus ?? 301,
      headers: {
        location: legacy,
        'cache-control': legacyStatus === 302 ? 'no-store' : 'public, max-age=3600',
      },
    });
  }
  // An old unprefixed URL of a locale-path store: an empty-body redirect here, never a render (Ruling
  // LOCALE-REDIRECT-EDGE-1). Null = undecidable, Next handles it exactly as before.
  const cacheApi = (globalThis as unknown as { caches?: { default?: RedirectCache } }).caches
    ?.default;
  const localeRedirect = await edgeLocaleRedirect(
    request,
    env,
    async host => {
      const v = await storeVerdict(host, DEMO_EDGE_API_URL, lookup);
      return v.ok ? (v.defaultLanguage ?? null) : null;
    },
    cacheApi
      ? {
          store: cacheApi,
          waitUntil: p => (ctx as { waitUntil(p: Promise<unknown>): void }).waitUntil(p),
        }
      : undefined
  );
  if (localeRedirect) return localeRedirect;
  // route.kind === 'next' — all merchant domains + platform subdomains,
  // routed to the Next storefront exactly as before this carve-out.
  // Demo showroom hosts only (Ruling DEMO-EDGE-1): served from the edge cache when eligible.
  const waitCtx = ctx as { waitUntil(p: Promise<unknown>): void };
  const rawOrigin = (r: Request) =>
    timePhase<Response>('origin', () => nextHandler.fetch(r, env, ctx));
  // An old address whose redirect was just dropped because no shop owns it gets the same answer as an unknown new one.
  const unownedLegacyHost = legacyCandidate !== null && legacy === null;
  // Policies, cart, and other store-neutral leaf pages can render a 200 without a real shop.
  // Decide before Next sends the status; reuse the resolver's existing bounded verdict.
  if (
    (unownedLegacyHost ||
      (hostname.endsWith(`.${BRAND.hosts.storeZone}`) &&
        parseStoreHost(hostname).kind === 'subdomain')) &&
    shouldWatchReads(request) &&
    !/\.[^/]+\/?$/.test(pathname) &&
    !new URLSearchParams(search).has('_preview')
  ) {
    const verdict = await storeVerdict(hostname, DEMO_EDGE_API_URL, lookup);
    if (!verdict.ok && (verdict.miss === true || isRecentDefinitiveMiss(hostname))) {
      return missingStoreDocument(request, rawOrigin);
    }
  }
  // Ruling LOCALIZED-404-EDGE-1: a notFound() thrown from a page comes back as Next's bare error shell; answer the
  // localized not-found instead. Wrapped here so the edge caches below see the fixed 404.
  // Ruling RENDER-COMPLETE-1: each render runs in its own scope; the edge caches ask it, after the body is read, whether any
  // fallback was taken, and keep nothing of a page that fell back.
  const origin = (r: Request): Promise<Response> =>
    trackRender(
      async () => withLocalized404(r, await rawOrigin(r), rawOrigin),
      shouldWatchReads(r) // only a page render has its API reads watched; the relay's writes pass through untouched
    );
  const allow = edgeAllowlistFromEnv(env);
  // A storefront purge from the API: after Next accepts it, record the per-store epoch (Ruling STORE-EDGE-1)
  // so every data centre stops serving pages rendered before it. ALWAYS, even while the layer is off (Ruling
  // STORE-EDGE-2): turning it back on must never serve a copy rendered before a purge that happened meanwhile.
  if (r2 && request.method === 'POST' && pathname === '/api/revalidate') {
    let tags: string[] = [];
    try {
      const body = (await request.clone().json()) as { tags?: unknown };
      if (Array.isArray(body.tags))
        tags = body.tags.filter((t): t is string => typeof t === 'string');
    } catch {
      // not a purge we understand: Next answers it (400); nothing to record
    }
    const res = await origin(request);
    if (res.ok && tags.length > 0) {
      try {
        await bumpEpochs(r2, tags, Date.now(), undefined, undefined, p => waitCtx.waitUntil(p));
      } catch (e) {
        // Same outcome as before (the error reaches the caller as a failed purge: the API retries it and then queues the
        // durable job), but logged once with the store tags only: never the body, never the secret.
        console.error(
          '[revalidate] epoch bump failed',
          tags
            .filter(t =>
              /^(store-slug|store-domain|products|categories|bundles|layout|pwa|blog):/.test(t)
            )
            .slice(0, 4),
          e instanceof Error ? e.message : 'error'
        );
        throw e;
      }
    }
    return res;
  }
  const edgeCache = (
    globalThis as unknown as {
      caches?: { default?: Parameters<typeof serveStoreEdge>[3]['cache'] };
    }
  ).caches?.default;
  // Cached HTML names this build's `/_next/static` files: both layers key by the Worker version (Ruling EDGE-BUILD-1).
  const build = edgeBuildId(env);
  if (!build) warnNoBuildId();
  return serveDemoEdge(
    request,
    waitCtx,
    r => {
      // Not a demo request: real stores that the operator listed may use the store edge cache.
      if (allow.size === 0 || !edgeCache) return origin(r);
      return serveStoreEdge(r, waitCtx, origin, {
        allow,
        r2,
        cache: edgeCache,
        build,
        verdict: host => storeVerdict(host, DEMO_EDGE_API_URL, lookup),
        now: Date.now,
        count: edgeStatsCounter(env.EDGE_STATS),
      });
    },
    host => isDemoStoreHost(host, DEMO_EDGE_API_URL, lookup),
    build
  );
}

export default Sentry.withSentry(
  (env: WorkerEnv) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: env.SENTRY_DSN ? 0.1 : 0,
    environment: env.CF_ENV_NAME || 'production',
    // Free-text query values (?search=, ?q=, ?email=, ?phone=) never leave in an event,
    // a transaction or a breadcrumb (@ebda/shared sentry-url-scrub).
    beforeSend: event => scrubSentryEvent(event),
    beforeSendTransaction: event => scrubSentryEvent(event),
    beforeBreadcrumb: breadcrumb => scrubSentryBreadcrumb(breadcrumb),
  }),
  baseHandler
);
