/**
 * The SERVER-side stand-in for `posthog-js` in the Cloudflare build only, like sentry-worker-stub.ts (Ruling WEB-COLD-3).
 *
 * `posthog-js` runs in the browser only: PostHogProvider touches it inside effects and behind `typeof window` checks. Its
 * import still put about 300 KB of script into the Worker. The browser keeps the real library (alias condition `browser`,
 * next.config.js); tests/unit/posthog-worker-stub.test.ts fails when a server render starts to need it.
 */
export default {};
