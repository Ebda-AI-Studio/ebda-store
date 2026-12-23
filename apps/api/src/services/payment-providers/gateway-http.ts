/**
 * Shared plumbing for the Egyptian gateway adapters (SP6b): Paymob, Kashier, Fawry.
 *
 *  - `gatewayRequest`: one bounded HTTP call to a gateway, every failure mapped to a
 *    `PaymentProviderError` so the circuit breaker can tell an outage (timeout,
 *    unreachable, 5xx) from a request the gateway refused (4xx);
 *  - `resolveBaseUrl`: sandbox / live base URL, with the stub override the tests and
 *    the buy-flow parity harness use (honoured only outside production);
 *  - `safeEqual`: constant-time string comparison for signatures;
 *  - `IdempotencyCache`: the adapter-side half of "same key, same result, no second
 *    provider call" (the gateways have no idempotency header);
 *  - `moneyFromGateway`: decimal strings / numbers a gateway sends -> integer
 *    piastres, or `WEBHOOK_MALFORMED`. Integer string math (the region helpers), no
 *    float: `0.29 * 100 = 28.999999999999996` is exactly the defect this prevents.
 */
import crypto from 'node:crypto';
import { toMinor } from '@ebda/shared';
import { cfWaitUntil } from '../../cf/bindings';
import { isEndedRequestError } from '../../lib/identity-timeout';
import logger from '../../lib/logger';
import { callProvider } from './provider-call';

/** An open gateway call older than this is lost (the call deadline is 10 s and waitUntil gives 30 s). */
const IDEMPOTENCY_STUCK_MS = 45_000;
import {
  PaymentProviderError,
  type PaymentProviderErrorCode,
  type ProviderMode,
  type WebhookHeaders,
} from './types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GatewayAdapterOptions {
  /** Injected transport (the tests' in-process stub); default: the global `fetch`. */
  fetchImpl?: FetchLike;
  /** Per-call budget; default `PAYMENT_PROVIDER_TIMEOUT_MS` / 10 s. */
  timeoutMs?: number;
  /** Explicit base URLs (tests); beats the env override and the built-in defaults. */
  baseUrls?: Partial<Record<ProviderMode, string>>;
}

export interface BaseUrls {
  sandbox: string;
  live: string;
}

/**
 * Base URL for a mode. `<PROVIDER>_BASE_URL` redirects an adapter to a stub (parity
 * harness, local dev); like the legacy override it is honoured only outside
 * production or with `PAYMENT_PROVIDER_STUB=1`, so it can never redirect real money.
 * It is an ENV setting, never a per-merchant one: a merchant-chosen URL would let a
 * store point the server at an internal address (SSRF).
 */
export function resolveBaseUrl(
  envVar: string,
  defaults: BaseUrls,
  mode: ProviderMode,
  explicit?: GatewayAdapterOptions['baseUrls']
): string {
  const fromOptions = explicit?.[mode];
  if (fromOptions) return fromOptions.replace(/\/+$/, '');
  const override = process.env[envVar]?.trim();
  if (
    override &&
    (process.env.NODE_ENV !== 'production' || process.env.PAYMENT_PROVIDER_STUB === '1')
  ) {
    return override.replace(/\/+$/, '');
  }
  return defaults[mode];
}

const truncate = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}...` : s);

/**
 * One gateway call. Resolves with the parsed JSON body of a 2xx answer. A 5xx / 429 /
 * transport failure is an OUTAGE; 401/403 is a merchant credential problem
 * (`PROVIDER_MISCONFIGURED`, not an outage); `notFound` maps a 404 (status / refund
 * lookups); any other 4xx is `PROVIDER_REJECTED`. Secrets never reach the message:
 * only the HTTP status and a truncated, gateway-authored reason.
 */
export async function gatewayRequest<T = Record<string, unknown>>(
  op: string,
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number | undefined,
  opts: { notFound?: PaymentProviderErrorCode } = {}
): Promise<T> {
  return callProvider(
    op,
    async signal => {
      const res = await fetchImpl(url, { ...init, signal });
      const text = await res.text();
      let body: unknown = {};
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          if (res.ok) {
            throw new PaymentProviderError(
              'PROVIDER_UNAVAILABLE',
              `${op}: gateway answered ${res.status} with a body that is not JSON`
            );
          }
        }
      }
      if (res.ok) return body as T;
      const reason = gatewayReason(body) ?? text;
      if (res.status === 404 && opts.notFound) {
        throw new PaymentProviderError(opts.notFound, `${op}: not found at the gateway`);
      }
      if (res.status === 401 || res.status === 403) {
        throw new PaymentProviderError(
          'PROVIDER_MISCONFIGURED',
          `${op}: the gateway refused the merchant credentials (HTTP ${res.status})`,
          // a 403 can be a firewall block on our server, so it proves nothing about the key
          res.status === 401
        );
      }
      if (res.status >= 500 || res.status === 429 || res.status === 408) {
        throw new PaymentProviderError('PROVIDER_UNAVAILABLE', `${op}: gateway HTTP ${res.status}`);
      }
      throw new PaymentProviderError(
        'PROVIDER_REJECTED',
        `${op}: gateway HTTP ${res.status}${reason ? `: ${truncate(String(reason))}` : ''}`
      );
    },
    timeoutMs
  );
}

function gatewayReason(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const b = body as Record<string, unknown>;
  for (const k of ['message', 'detail', 'error', 'statusDescription', 'description']) {
    const v = b[k];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}

/** Constant-time comparison of two strings (hashed first so differing lengths do not leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}

export function webhookHeader(headers: WebhookHeaders, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

export function rawBodyText(rawBody: string | Buffer): string {
  return typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
}

export function parseJsonBody(rawBody: string | Buffer): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBodyText(rawBody));
  } catch {
    throw new PaymentProviderError('WEBHOOK_MALFORMED', 'webhook body is not JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PaymentProviderError('WEBHOOK_MALFORMED', 'webhook body is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/**
 * A money value a gateway sent (decimal string or number with at most two decimals,
 * e.g. "123.45", 99.5) -> integer piastres. Anything else is `WEBHOOK_MALFORMED`.
 */
export function moneyFromGateway(value: unknown, what: string): number {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new PaymentProviderError('WEBHOOK_MALFORMED', `${what} is missing`);
  }
  try {
    // A JS number's shortest decimal repr is what the gateway meant (99.5 -> "99.5").
    return toMinor(typeof value === 'number' ? String(value) : value.trim());
  } catch {
    throw new PaymentProviderError('WEBHOOK_MALFORMED', `${what} is not an EGP amount`);
  }
}

/** An integer-piastre value a gateway sent (Paymob `amount_cents`). */
export function integerPiastres(value: unknown, what: string): number {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new PaymentProviderError('WEBHOOK_MALFORMED', `${what} is not an integer piastre amount`);
  }
  return n;
}

/**
 * Same key -> same result, with ONE call in flight per key. The gateways have no
 * idempotency header, so this is the adapter's half of the contract; the other half
 * is the caller's: a stable `idempotencyKey` per (order, attempt) and, for refunds,
 * the refund-claim ledger in `PaymentService.refund`. Keys are scoped by a hash of
 * the merchant's credentials so two merchants never share a slot. Bounded and
 * time-limited (a settled entry is dropped after `ttlMs`; a failed call is never
 * remembered, so it can be retried).
 */
export class IdempotencyCache<T> {
  private readonly entries = new Map<string, { at: number; settled: boolean; value: Promise<T> }>();
  constructor(
    private readonly max = 5_000,
    private readonly ttlMs = 24 * 3_600_000,
    private readonly stuckMs = IDEMPOTENCY_STUCK_MS
  ) {}

  /**
   * FOUND-MONEY (third money group): a shopper who disconnects while the gateway call is open used to take the call's entry
   * with them. The settle handler (and the `finally` that dropped a failed entry) belonged to the dead request, so the
   * entry stayed for ever and every retry joined a promise that never settled, while the gateway may already have opened
   * the payment page. Now:
   *  1. the call is handed to `cfWaitUntil`, so a disconnect does not cancel it; its result is kept and the retry gets the
   *     SAME answer (the same payment page) instead of a second call;
   *  2. the entry is cleared by the call's own settle handler, not by a caller's `finally` (a failed call is still never
   *     remembered);
   *  3. a retry that finds the call still open waits at most until `stuckMs` after it began, then fails with a retryable
   *     `PROVIDER_UNAVAILABLE`. A call is NEVER re-run while it may still be running or may have reached the gateway: only
   *     an entry that stayed open past `stuckMs` (far beyond the 10 s call deadline, so it is lost) is replaced, and that
   *     is logged as an error so ops can look for a stray payment page.
   */
  async once(scope: string, key: string, run: () => Promise<T>): Promise<T> {
    const id = `${crypto.createHash('sha256').update(scope).digest('hex').slice(0, 16)}:${key}`;
    const hit = this.entries.get(id);
    if (hit) {
      const age = Date.now() - hit.at;
      if (hit.settled ? age < this.ttlMs : age < this.stuckMs) return this.join(hit, age);
      if (!hit.settled) {
        logger.error(
          { provider: 'gateway', ageMs: age },
          '[payment] a gateway call stayed open past its limit; calling again with the same key'
        );
      }
      this.entries.delete(id);
    }
    const value = (async () => run())();
    const entry = { at: Date.now(), settled: false, value };
    this.entries.set(id, entry);
    value.then(
      () => {
        entry.settled = true;
      },
      () => {
        if (this.entries.get(id) === entry) this.entries.delete(id);
      }
    );
    cfWaitUntil(value);
    if (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return value;
  }

  private async join(entry: { settled: boolean; value: Promise<T> }, ageMs: number): Promise<T> {
    if (entry.settled) return entry.value;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(retryLater()), Math.max(0, this.stuckMs - ageMs));
    });
    try {
      return await Promise.race([entry.value, patience]);
    } catch (err) {
      // The first call belongs to a request that has ended: do not re-run it (it may have reached the gateway).
      if (isEndedRequestError(err)) throw retryLater();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

const retryLater = () =>
  new PaymentProviderError(
    'PROVIDER_UNAVAILABLE',
    'the payment is still being opened at the gateway, try again in a moment'
  );

/** Scope string for `IdempotencyCache.once`: identifies the merchant account without keeping a secret. */
export function credentialScope(parts: Array<string | undefined>): string {
  return parts.map(p => p ?? '').join('|');
}

/** A stable, short, gateway-safe reference for (order, attempt): `ORD-1042-3fa9c1d2b7`. */
export function merchantReference(orderNumber: string | undefined, idempotencyKey: string): string {
  const tail = crypto.createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 10);
  const head = (orderNumber ?? 'ORD').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'ORD';
  return `${head}-${tail}`;
}
