'use client';

import { purgePostHogStorage } from '../lib/posthog-purge';
import { useEffect, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import type { PostHog } from 'posthog-js';
import { afterLoadIdle, withSentry } from '../lib/client-telemetry';
import { pageCarriesSigninCredential, scrubPostHogCapture } from '@ebda/shared';
import { useConsent } from '../contexts/ConsentContext';

/**
 * PostHog product analytics — storefront side.
 *
 * Gated on the marketing consent cookie because PostHog captures
 * page views + click data + visitor identifiers, which falls under
 * the GDPR / applicable GCC data-protection law (see
 * docs/privacy/data-map.md) "analytics cookies" category and
 * requires opt-in. Same gate as the Meta / GA / TikTok pixels.
 *
 * Init flow:
 *   1. Visitor lands → consent banner shows (no PostHog loaded).
 *   2. Visitor clicks "Accept all" or "Customize → marketing on".
 *   3. setConsent({marketing:true}) writes the cookie + reloads.
 *   4. After reload, this provider sees consent.marketing === true
 *      and calls posthog.init() ONCE for the session.
 *   5. Subsequent route changes auto-capture via posthog's
 *      browser-router hook.
 *
 * SCALE-31 B: the library is downloaded only after consent, and only once the page has loaded and is idle. Events sent
 * while it is on its way are kept and sent after init.
 *
 * No-op when NEXT_PUBLIC_POSTHOG_KEY is missing (dev / preview /
 * pre-account-creation).
 */

let client: PostHog | null = null;
let loading = false;
const waiting: Array<[string, Record<string, unknown> | undefined]> = [];
const WAITING_MAX = 20;

/** Runs once, when the library has arrived. */
function startPostHog(posthog: PostHog, apiKey: string, apiHost: string): void {
  // posthog-js is safe to init multiple times — internal guard,
  // but we still skip the call when already initialised to avoid
  // a console warning on hot reload.
  if (posthog.__loaded) return;
  if (pageBlocked()) return;

  posthog.init(apiKey, {
    api_host: apiHost,
    // Don't capture IP — the EU/GCC PoV: IPs are PII under GDPR
    // and applicable GCC data-protection law (see
    // docs/privacy/data-map.md). Visitor identity comes from PostHog's
    // distinct_id cookie (anonymous by default until we call
    // posthog.identify(userId) at login).
    ip: false,
    // Capture pageviews automatically on route change (Next.js
    // App Router doesn't fire window.history events the same way
    // SPAs do; posthog has a config flag for this).
    capture_pageview: 'history_change',
    // Session recording off by default — we only want behavioural
    // analytics, not session replay (which has bigger consent
    // implications).
    disable_session_recording: true,
    // Error Tracking autocapture: emit a $exception event for every
    // unhandled JS error + promise rejection. Was off — client-side
    // errors were invisible in PostHog (0 $exception events ever).
    capture_exceptions: true,
    // Respect Do Not Track + Global Privacy Control.
    respect_dnt: true,
    // Persistence type: cookie + localStorage. Cookie alone won't
    // survive Safari ITP 7-day cap; localStorage backs it up.
    persistence: 'localStorage+cookie',
    // Free-text query values (?q=, ?search=, ?email=, ?phone=) never leave in a capture:
    // an old storefront search link was /search?q=<term>; the term now lives in history state (@ebda/shared sentry-url-scrub, Ruling SEARCH-URL-1).
    // A capture made while the address is an emailed sign-in page (a later in-app route) is dropped, not just scrubbed.
    before_send: capture => (pageBlocked() ? null : scrubPostHogCapture(capture)),
  });
  client = posthog;
  for (const [name, properties] of waiting.splice(0)) posthog.capture(name, properties);
  // Session-replay is deliberately off (see above), so link PostHog ↔ Sentry
  // by distinct_id: a Sentry error then carries the id to look up that
  // visitor's PostHog event stream, without recording their screen.
  const distinctId = posthog.get_distinct_id?.();
  if (distinctId) {
    const sessionId = posthog.get_session_id?.();
    withSentry(sentry => {
      sentry.setTag('posthog_distinct_id', distinctId);
      sentry.setContext('posthog', { distinct_id: distinctId, session_id: sessionId });
    });
  }
}

interface Props {
  children: ReactNode;
}

/** The live page is an emailed sign-in page or carries a credential in its #fragment: no third-party analytics. A query is scrubbed, not blocked. */
function pageBlocked(): boolean {
  return pageCarriesSigninCredential(window.location);
}

export function PostHogProvider({ children }: Props) {
  const { consent } = useConsent();
  // A blocked sign-in page is left by navigating in the app (no reload): the effect below runs again on every route change.
  const pathname = usePathname();
  const marketingConsentGranted = consent?.marketing === true;
  const apiKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  const apiHost = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://eu.i.posthog.com';

  const decided = consent !== null;
  useEffect(() => {
    // Rejected, or an earlier Accept withdrawn: nothing may stay on the device (the page reloads on a change).
    if (decided && !marketingConsentGranted) purgePostHogStorage();
  }, [decided, marketingConsentGranted]);

  useEffect(() => {
    if (!apiKey || !marketingConsentGranted) return;
    if (typeof window === 'undefined') return;
    if (client?.__loaded || loading) return;
    // Analytics reads the page address: stay off the emailed sign-in pages and any page whose address carries a credential.
    if (pageBlocked()) return;

    loading = true;
    afterLoadIdle(() => {
      // The visitor may have moved to a sign-in page while the page was still loading.
      if (pageBlocked()) {
        loading = false;
        return;
      }
      import('posthog-js')
        .then(({ default: posthog }) => startPostHog(posthog, apiKey, apiHost))
        .catch(() => {})
        .finally(() => {
          loading = false;
        });
    });
  }, [apiKey, apiHost, marketingConsentGranted, pathname]);

  return <>{children}</>;
}

/**
 * Helper for component-level event capture. No-op when posthog
 * isn't loaded (consent not granted, key not configured).
 */
export function captureEvent(eventName: string, properties?: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  if (client) client.capture(eventName, properties);
  else if (loading && waiting.length < WAITING_MAX) waiting.push([eventName, properties]);
}
