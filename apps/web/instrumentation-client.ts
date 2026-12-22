/**
 * Sentry — client-side (browser) initialization.
 *
 * Next.js loads `instrumentation-client.ts` automatically into the browser
 * bundle before the app's own code runs (Next 15.3+ / Sentry SDK v9+). This is
 * the canonical client hook and REPLACES the old `sentry.client.config.ts`
 * convention, which only worked when `next.config.js` was wrapped in
 * `withSentryConfig` — it was NOT here, so client Sentry silently never loaded
 * (on Vercel OR Cloudflare). Moving the init into this file fixes that latent
 * gap on every deploy target, and — unlike `instrumentation.ts` (server) — this
 * file is NOT moved aside by `scripts/cf-build.sh`, so it works under OpenNext
 * on Cloudflare Workers too.
 *
 * Captures: hydration errors, client-side route errors, uncaught promise
 * rejections, addEventListener errors. Does NOT capture SSR errors (that's
 * sentry.server.config.ts, loaded via instrumentation.ts on server targets).
 *
 * SCALE-31 B: the SDK itself (src/lib/sentry-client.ts) loads after the page has loaded and is idle, or at once on the
 * first error; errors raised before that are queued and still sent (src/lib/client-telemetry.ts).
 *
 * No-op when NEXT_PUBLIC_SENTRY_DSN_WEB is missing so local dev + preview
 * deploys without the env var still build and run cleanly.
 */
import { onRouterTransitionStart, startSentry } from './src/lib/client-telemetry';

startSentry();

// Next.js App Router navigation instrumentation - forwards to Sentry once it has loaded.
export { onRouterTransitionStart };
