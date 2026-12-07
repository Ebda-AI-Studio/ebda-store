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
} from '../foundation/observe/url-scrub';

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
const SECRET_PARAM_VALUE_RE = /(^|[?&;])([^=&#?\s;]+)=([^&#\s"';]*)/g;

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
    out = out.replace(SECRET_PARAM_VALUE_RE, (whole, lead: string, key: string, value: string) =>
      value && value !== REDACTED_QUERY_VALUE && SECRET_PARAM_RE.test(decodeKey(key))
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

/** Copy-on-write deep walk: every string through `redactUrlSecrets`; the input (maybe frozen) is never mutated. */
function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactUrlSecrets(value);
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    // `query_string` as `[name, value]` pairs.
    if (
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      value[1] &&
      SECRET_PARAM_RE.test(value[0])
    ) {
      return [value[0], REDACTED_QUERY_VALUE];
    }
    let out: unknown[] | undefined;
    value.forEach((item, i) => {
      const next = walk(item, depth + 1, seen);
      if (next !== item) (out ??= [...value])[i] = next;
    });
    return out ?? value;
  }
  if (!isPlain(value)) return value;
  const obj = value as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  for (const key of Object.keys(obj)) {
    const item = obj[key];
    const next = walk(item, depth + 1, seen);
    if (next !== item) (out ??= { ...obj })[key] = next;
  }
  const qs = (out ?? obj).query_string;
  if (qs && typeof qs === 'object' && !Array.isArray(qs)) {
    const q = qs as Record<string, unknown>;
    let q2: Record<string, unknown> | undefined;
    for (const k of Object.keys(q)) {
      if (q[k] && SECRET_PARAM_RE.test(k)) (q2 ??= { ...q })[k] = REDACTED_QUERY_VALUE;
    }
    if (q2) (out ??= { ...obj }).query_string = q2;
  }
  return out ?? obj;
}

function scrubSecrets<T>(value: T): T {
  return walk(value, 0, new WeakSet()) as T;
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
