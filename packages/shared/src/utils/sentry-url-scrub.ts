/**
 * The URL/query scrubber for Sentry, PostHog and API logs lives in the foundation (`observe/url-scrub`, vendored, byte-pinned by
 * foundation.lock.json; Ruling FDN-OBSERVE-1). This file keeps the old import path so no call site changes, and adds the Store-side
 * layer on top: URL SECRETS (a Telegram bot token in the request path, signed-URL query params, generic token / key / secret
 * params). `scrubSentryEvent`, `scrubSentryBreadcrumb` and `scrubPostHogCapture` below run that layer first and then the
 * foundation scrub, so every Sentry / PostHog hook in every app is covered without touching its wiring.
 *
 * Why here and not in the foundation: the vendored files are managed (editing them breaks the lock). The same layer belongs in
 * the foundation `url-scrub` next to `redactPathSecrets`; until it lands there this wrapper is the Store's protection.
 *
 * Origin: Sentry issues EBDA-API-25 / EBDA-API-1Z recorded outbound fetch breadcrumbs whose URL was
 * `https://api.telegram.org/bot<token>/sendMessage` (the alert transport in `foundation/observe/telegram.ts`).
 */
import {
  REDACTED_QUERY_VALUE,
  scrubPostHogCapture as foundationScrubPostHogCapture,
  scrubSentryBreadcrumb as foundationScrubSentryBreadcrumb,
  scrubSentryEvent as foundationScrubSentryEvent,
  urlCarriesSensitiveQuery as foundationUrlCarriesSensitiveQuery,
} from '../foundation/observe/url-scrub';
import { isFormFieldParam } from './page-not-ready';

export * from '../foundation/observe/url-scrub';

/** Telegram Bot API path credential: `bot<numeric id>:<secret>` (also `/file/bot<...>/`). Shape-based, wherever it appears. */
const TELEGRAM_BOT_TOKEN_RE = /\bbot\d{5,}:[A-Za-z0-9_-]{20,}/gi;

/**
 * Query parameters (lower-cased, decoded) whose value is a credential: signed-URL parts (`X-Amz-Signature`,
 * `X-Amz-Credential`, `X-Amz-Security-Token`, GCS `X-Goog-Signature`, Azure `sig`) and the generic token / key / secret family.
 * Deliberately NOT every `x-amz-*` (algorithm, date, expires, signed headers stay readable for debugging).
 */
const SECRET_PARAM_RE =
  /token|secret|signature|credential|password|passwd|authorization|api[-_]?key|access[-_]?key|private[-_]?key|^(?:key|sig|auth|apikey|jwt|bearer)$|[-_]key$/i;
// A parameter starts at the string start, `?`, `&`, `;` or `#`: the emailed one-time links carry their credential in the
// FRAGMENT (`#token=…` shopper and staff links, `#code=…` owner links), and SDKs record the full page address.
const SECRET_PARAM_VALUE_RE = /(^|[?&;#])([^=&#?\s;]+)=([^&#\s"';]*)/g;
/** Keys that are a credential only inside a #fragment. */
const FRAGMENT_CODE_RE = /^(?:code|otp)$/i;

/**
 * Editor preview credentials carried in the storefront PAGE address inside the admin editor iframe: `_builder` (the canvas
 * token, which also opens a CLOSED shop's catalogue to its owner: CLOSED-SHOP-OWNER-PREVIEW-1) and `_layoutDraft` (the
 * layout-draft token). Their values never reach Sentry, PostHog or a log, and an ad pixel stays off such a page. Store-side
 * until the foundation `url-scrub` list carries them (the vendored file is byte-pinned).
 */
const PREVIEW_CREDENTIAL_PARAMS = new Set(['_builder', '_layoutdraft']);
/** The request header the storefront forwards the canvas token in (apps/web/middleware.ts). */
const PREVIEW_CREDENTIAL_HEADER = 'x-builder-preview-token';

function isPreviewCredential(key: string): boolean {
  return PREVIEW_CREDENTIAL_PARAMS.has(decodeKey(key).toLowerCase());
}

/** A credential, or a field a person fills in about themselves (name, address, ...: page-not-ready.ts). */
function isPrivateParam(key: string): boolean {
  return SECRET_PARAM_RE.test(key) || isFormFieldParam(key) || isPreviewCredential(key);
}

/** The foundation's check plus the private names above: an ad pixel stays off such a page address too. */
export function urlCarriesSensitiveQuery(
  search: string | { keys(): Iterable<string> } | null | undefined
): boolean {
  if (foundationUrlCarriesSensitiveQuery(search)) return true;
  if (!search) return false;
  const keys = typeof search === 'string' ? new URLSearchParams(search).keys() : search.keys();
  return Array.from(keys).some(k => isFormFieldParam(k) || isPreviewCredential(k));
}

/**
 * The pages an emailed one-time link opens: the storefront's `/auth/verify-email` and `/auth/reset-password` (with or without
 * the `/ar` or `/en` language prefix), and the owner app's `/verify-email`, `/reset-password` and `/accept-invite`.
 */
const EMAILED_SIGNIN_PAGE_RE =
  /^(?:\/(?:ar|en))?(?:\/auth)?\/(?:verify-email|reset-password|accept-invite)\/?$/i;

/**
 * Whether a page is unfit for ANY third-party script that reads the page address (ad pixels, analytics, session capture): the
 * emailed verify / reset pages themselves (whatever the address bar holds at that moment, the one-time token is taken out of it
 * on load but a script may read it first), a key of main's sensitive-query list in the QUERY, or a credential in the #FRAGMENT (`#token=`, `#code=`,
 * `#otp=`, and the usual sensitive keys). A harmless fragment such as `#reviews` is fine.
 */
export function pageBlockedForThirdParties(loc: PageLocation): boolean {
  return pageCarriesSigninCredential(loc) || urlCarriesSensitiveQuery(loc.search);
}

interface PageLocation {
  pathname: string;
  search: string;
  hash: string;
}

/**
 * The narrower question analytics and session capture ask: is this an emailed sign-in page, or does its #FRAGMENT carry a
 * credential? The QUERY is not looked at: a payment gateway returns the shopper to the success page with its own signed
 * parameters (`signature`, `hmac`, a card-data token), a typed search term or a cart-restore link is equally a query; those
 * values stay scrubbed from Sentry and PostHog and the page keeps its analytics and Purchase event. The pixels use the wider
 * check above, which adds only main's own query key list.
 */
export function pageCarriesSigninCredential(loc: PageLocation): boolean {
  if (EMAILED_SIGNIN_PAGE_RE.test(loc.pathname)) return true;
  const fragment = new URLSearchParams(loc.hash.replace(/^#/, ''));
  if (urlCarriesSensitiveQuery(fragment)) return true;
  for (const key of fragment.keys())
    if (FRAGMENT_CODE_RE.test(key) || SECRET_PARAM_RE.test(key)) return true;
  return false;
}

function decodeKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
}

/** Redact secrets that ride inside a URL or free text: Telegram bot path tokens and secret-looking query values. Keys stay. */
export function redactUrlSecrets(text: string): string {
  if (typeof text !== 'string') return text;
  let out = text;
  if (out.length >= 20 && /bot\d/i.test(out)) {
    out = out.replace(TELEGRAM_BOT_TOKEN_RE, `bot${REDACTED_QUERY_VALUE}`);
  }
  if (out.includes('=')) {
    const src = out;
    out = src.replace(
      SECRET_PARAM_VALUE_RE,
      (whole, lead: string, key: string, value: string, offset: number) =>
        value &&
        value !== REDACTED_QUERY_VALUE &&
        (isPrivateParam(decodeKey(key)) ||
          // inside a #fragment a bare `code` / `otp` is the emailed one-time code (`/reset-password?email=…#code=482913`);
          // in a query `code` stays readable (a coupon code is not a credential)
          (FRAGMENT_CODE_RE.test(decodeKey(key)) &&
            src.slice(0, offset + lead.length).includes('#')))
          ? `${lead}${key}=${REDACTED_QUERY_VALUE}`
          : whole
    );
  }
  return out;
}

const MAX_DEPTH = 16;

function isPlain(v: object): boolean {
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

const TOO_DEEP = '[Filtered: too deep]';

/**
 * Deep CLONE walk: every string through `redactUrlSecrets`; the input (maybe frozen) is never mutated and no raw container
 * of the input is ever returned. Fail closed:
 *  - a container reached a second time (shared reference, cycle) returns its memoised SCRUBBED clone, never the original;
 *  - a container deeper than MAX_DEPTH is replaced by a placeholder (strings at any depth are still scrubbed).
 * The clone is always fresh and unfrozen, so the foundation scrub that runs after can edit it in place for every reference.
 */
function walk(value: unknown, depth: number, memo: WeakMap<object, unknown>): unknown {
  if (typeof value === 'string') return redactUrlSecrets(value);
  if (!value || typeof value !== 'object') return value;
  const done = memo.get(value);
  if (done !== undefined) return done;
  if (depth > MAX_DEPTH) return TOO_DEEP;
  if (Array.isArray(value)) {
    // `query_string` as `[name, value]` pairs.
    if (
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      value[1] &&
      isPrivateParam(value[0])
    ) {
      const pair = [value[0], REDACTED_QUERY_VALUE];
      memo.set(value, pair);
      return pair;
    }
    const out: unknown[] = [];
    memo.set(value, out);
    for (const item of value) out.push(walk(item, depth + 1, memo));
    return out;
  }
  if (!isPlain(value)) return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  memo.set(value, out);
  for (const key of Object.keys(obj))
    out[key] =
      // a recorded request-header map (any case): the canvas token never leaves in clear
      key.toLowerCase() === PREVIEW_CREDENTIAL_HEADER && obj[key]
        ? REDACTED_QUERY_VALUE
        : walk(obj[key], depth + 1, memo);
  const qs = out.query_string;
  if (qs && typeof qs === 'object' && !Array.isArray(qs)) {
    // `qs` is already a clone of the input's object (nothing shared with the input); redact its secret-keyed values
    const q = qs as Record<string, unknown>;
    for (const k of Object.keys(q)) if (q[k] && isPrivateParam(k)) q[k] = REDACTED_QUERY_VALUE;
  }
  return out;
}

function scrubSecrets<T>(value: T): T {
  return walk(value, 0, new WeakMap()) as T;
}

/** Sentry `beforeSend` / `beforeSendTransaction`: URL secrets first, then the foundation scrub. Use the RETURN value. */
export function scrubSentryEvent<T>(event: T): T {
  return foundationScrubSentryEvent(scrubSecrets(event));
}

/** Sentry `beforeBreadcrumb`: fetch / xhr / navigation breadcrumbs carry the full URL. */
export function scrubSentryBreadcrumb<T>(breadcrumb: T): T {
  return foundationScrubSentryBreadcrumb(scrubSecrets(breadcrumb));
}

/** PostHog `before_send`. */
export function scrubPostHogCapture<T>(capture: T | null): T | null {
  return capture == null ? capture : foundationScrubPostHogCapture(scrubSecrets(capture));
}

/** The two history members used (this package is built without the DOM lib). */
interface HistoryLike {
  state: unknown;
  replaceState(data: unknown, unused: string, url?: string | null): void;
}

/**
 * Next's app router keeps the RENDERED query of a page in its history entry (`history.state`: the tree's page segment and
 * `renderedSearch`), so cleaning the address bar leaves a mailed `?token=` (or `?email=`) behind in the entry. This swaps the
 * old query for the new one everywhere in the current entry's state, without a URL change. The state keeps the router's own
 * keys (`__NA`), so Next's `replaceState` patch passes it straight through.
 */
export function scrubHistoryEntryQuery(
  oldSearch: string,
  newSearch: string,
  hist: HistoryLike = (globalThis as unknown as { history: HistoryLike }).history
): void {
  if (!oldSearch || oldSearch === newSearch || hist.state == null) return;
  const raw = JSON.stringify(hist.state);
  if (!raw.includes(oldSearch)) return;
  hist.replaceState(JSON.parse(raw.split(oldSearch).join(newSearch)), '');
}
