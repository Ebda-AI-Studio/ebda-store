import { pageBlockedForThirdParties, urlCarriesSensitiveQuery } from '@ebda/shared';

/**
 * Whether a page URL is unfit to hand to an ad pixel (Ruling PIXEL-CONSENT-1, launch blocker 32).
 * Every pixel library reads the page URL itself on init and on PageView and sends it to its
 * network, so a URL carrying a typed term, an email or a phone, or a one-time credential
 * (password reset, email verification, cart restore, WhatsApp cart token), must never be on a
 * page where a pixel is loaded. The key list is `SENSITIVE_QUERY_PARAMS`, the same one Sentry,
 * PostHog and the API's log lines scrub, so the three cannot drift.
 */
// pq-allow(unused-export): the query-only form, pinned by pixel-url-guard.test.ts; the components use pageBlockedForPixels
export const urlCarriesPixelBlockedQuery = urlCarriesSensitiveQuery;

/**
 * The whole page, not only its query: the emailed verify / reset pages themselves, a sensitive query, and a credential in the
 * #fragment (the emailed one-time links carry it there). Pixels, PostHog and any other third-party script stay off such a page.
 */
export const pageBlockedForPixels = pageBlockedForThirdParties;
