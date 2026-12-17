/**
 * Ruling RL-SSR-IP-6: a server render is charged to the shopper, not to this Worker.
 *
 * The API limits anonymous public reads per client address. Server-side fetches leave this Worker with
 * the Worker's own egress address, so without this every shopper's render shared one bucket. Here the
 * incoming request's `cf-connecting-ip` is held in AsyncLocalStorage for the life of the request, and
 * ONE `globalThis.fetch` wrapper (installed once per isolate) adds two headers to requests whose origin
 * is the API origin, and to nothing else:
 *   x-ebda-client-ip: <address>
 *   x-ebda-ssr-v2:    "<ts>.<hex HMAC>" bound to method + path + query + store host + address + time (below)
 * The API honours the address only when the v2 signature verifies, and only on its storefront read list
 * (apps/api/src/cf/ssr-client-ip.ts). The v1 `x-ebda-ssr-auth` header is retired (register rows 766, 768): never sent.
 * No address or no secret: no address header (the old behaviour).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { timeApiFetch } from './request-timing';
import { markReadFailed, markReadOk, watchingReads } from './render-completeness';

/**
 * Ruling RENDER-COMPLETE-1: an API read that throws or answers 429/5xx may be turned into a fallback by the page that asked, so the
 * render it belongs to is marked incomplete (the edge caches then keep nothing of it). A 4xx such as 404 is a real answer.
 */
async function watchApiRead(
  isApi: boolean,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  call: () => Promise<Response>
): Promise<Response> {
  // Only a GET/HEAD read made by a PAGE render is watched and buffered. Every other call (the relay's shopper writes: cart, orders,
  // payments, sign-in; relayed reads; anything outside a render) passes through exactly as it was: a write whose answer breaks
  // after its headers must reach the browser as the API sent it, never as a failure of the call (the add may have landed).
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (!isApi || (method !== 'GET' && method !== 'HEAD') || !watchingReads()) return call();
  // The read is identified by method + address, so a retry of the same read that then succeeds clears its own failure.
  const key = `${method} ${
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  }`;
  try {
    const res = await call();
    if (res.status >= 500 || res.status === 429) {
      markReadFailed(key);
      return res;
    }
    return await readJsonBody(key, res);
  } catch (error) {
    markReadFailed(key);
    throw error;
  }
}

/**
 * A JSON answer is read to its end here, once, for every caller (the callers `catch` a body that broke or does not parse and fall
 * back, which the status alone cannot show). A body that breaks or is not JSON marks the render; a good one is handed on as a
 * fresh response with the same status and headers. Other content types, and bodiless answers, pass through untouched.
 */
async function readJsonBody(key: string, res: Response): Promise<Response> {
  const type = res.headers.get('content-type') ?? '';
  if (!/\bjson\b/i.test(type) || res.body === null || res.status === 204 || res.status === 304) {
    markReadOk(key);
    return res;
  }
  let text: string;
  try {
    text = await res.text();
  } catch (error) {
    markReadFailed(key); // the body broke after the headers
    throw error;
  }
  try {
    if (text !== '') JSON.parse(text);
    markReadOk(key);
  } catch {
    markReadFailed(key); // a 200 that is not JSON
  }
  return new Response(text, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

export const CLIENT_IP_HEADER = 'x-ebda-client-ip';
/** The signed value a render with no shopper behind it forwards (Ruling RL-SSR-IP-6). */
export const NO_SHOPPER_ADDRESS = 'none';
/** next/dist/server/lib/patch-fetch-symbol.js */
const NEXT_PATCH_SYMBOL = Symbol.for('next-patch');

interface Forward {
  /** The shopper address, or null for a render with no shopper (background revalidation: v2 `none` marker only). */
  ip: string | null;
  secret: string;
}

/**
 * Ruling DO-BUDGET-2 (v2): a per-request signature, bound to method + path + query + store host + address + time, under a key
 * DERIVED from REVALIDATE_SECRET (HKDF-SHA256, info below) so a revalidate-token leak is not a limiter bypass and vice versa.
 * The API accepts it within +-60 s. Residual: both keys share one root secret.
 */
export const SSR_V2_HEADER = 'x-ebda-ssr-v2';
export const SSR_V2_INFO = 'ebda-ssr-forward.v2';
const SSR_V2_PREFIX = 'ebda-ssr-forward.v2\n';

const derived = new Map<string, Promise<CryptoKey>>();
function deriveSsrKey(
  secret: string,
  usage: 'sign' | 'verify',
  info: string = SSR_V2_INFO
): Promise<CryptoKey> {
  const k = `${usage}:${info}:${secret}`;
  let p = derived.get(k);
  if (!p) {
    p = crypto.subtle
      .importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'])
      .then(base =>
        crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new Uint8Array(0),
            info: new TextEncoder().encode(info),
          },
          base,
          { name: 'HMAC', hash: 'SHA-256', length: 256 },
          false,
          [usage]
        )
      );
    derived.set(k, p);
  }
  return p;
}

/** The exact bytes signed: the API rebuilds them from the request it received. */
function ssrV2Message(parts: {
  method: string;
  pathAndQuery: string;
  host: string;
  ip: string;
  ts: number;
}): string {
  return `${SSR_V2_PREFIX}${parts.method.toUpperCase()}\n${parts.pathAndQuery}\n${parts.host.toLowerCase()}\n${parts.ip}\n${parts.ts}`;
}

async function signSsrV2(
  secret: string,
  parts: { method: string; pathAndQuery: string; host: string; ip: string },
  now = Date.now()
): Promise<string> {
  const key = await deriveSsrKey(secret, 'sign');
  const mac = new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(ssrV2Message({ ...parts, ts: now }))
    )
  );
  return `${now}.${Array.from(mac, b => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Row 765: the relay (`/api/v1`) names the host it answers the browser from and the wrapper signs it, under its own HKDF key (info
 * below), over method + path + query + relay host + shopper address + time. The API reads it only on POST /auth/refresh.
 * Sent only when the relay set `x-ebda-relay-host` on the request (the browser cannot: auth-proxy.ts strips it) and a shopper address exists.
 */
export const RELAY_HOST_HEADER = 'x-ebda-relay-host';
export const RELAY_SIG_HEADER = 'x-ebda-relay-sig';
export const RELAY_INFO = 'ebda-relay-hop.v1';

// pq-allow(unused-export): test seam, imported by tests/unit/relay-migration.test.ts (signs with a chosen clock)
export async function signRelay(
  secret: string,
  parts: { method: string; pathAndQuery: string; host: string; ip: string },
  now = Date.now()
): Promise<string> {
  const key = await deriveSsrKey(secret, 'sign', RELAY_INFO);
  const msg = `${RELAY_INFO}\n${parts.method.toUpperCase()}\n${parts.pathAndQuery}\n${parts.host.toLowerCase()}\n${parts.ip}\n${now}`;
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
  return `${now}.${Array.from(mac, b => b.toString(16).padStart(2, '0')).join('')}`;
}

const store = new AsyncLocalStorage<Forward | null>();

function originOf(input: RequestInfo | URL): string | null {
  try {
    if (typeof input === 'string') return new URL(input).origin;
    if (input instanceof URL) return input.origin;
    return new URL(input.url).origin;
  } catch {
    return null;
  }
}

let installedFor: string | null = null;

/**
 * Wrap `globalThis.fetch` once per isolate. Requests to `apiOrigin` made inside `withClientAddress`
 * carry the signed address; every other fetch is passed through untouched (same arguments).
 */
export function installApiFetchForwarding(apiOrigin: string): boolean {
  if (installedFor !== null) return true;
  // Next's patched fetch keys its data cache on the request headers it is handed. Our wrapper must sit BELOW it
  // (Next computes the key, then calls down into us), or every shopper would get their own cache entry. On workerd
  // Next patches lazily, inside the server function OpenNext imports on the first request, so installing at module
  // scope puts us underneath. If Next has somehow patched first, forward nothing (the old shared bucket) rather
  // than split the cache.
  if ((globalThis as Record<symbol, unknown>)[NEXT_PATCH_SYMBOL] === true) {
    console.error(
      'SSR client address OFF: fetch was already patched by Next when the Worker entry loaded, so the forward headers would enter its cache key (Ruling RL-SSR-IP-6)'
    );
    return false;
  }
  installedFor = apiOrigin;
  const inner = globalThis.fetch;
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const fwd = store.getStore();
    if (!fwd || originOf(input) !== apiOrigin)
      return watchApiRead(originOf(input) === apiOrigin, input, init, () =>
        timeApiFetch(input, apiOrigin, () => inner(input, init))
      );
    const base = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    const headers = new Headers(base);
    // A shopper render forwards the address (address + v2 signature). A render with no shopper forwards ONLY a v2 signature over the address
    // `none`: bound to method + path + host + time, it makes the API key the request on THIS store's own bucket instead of the
    // storefront Worker's shared egress address (Ruling DO-BUDGET-2b). Never an exemption, never replayable (+-60 s).
    if (fwd.ip !== null) {
      headers.set(CLIENT_IP_HEADER, fwd.ip);
    }
    try {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      );
      headers.set(
        SSR_V2_HEADER,
        await signSsrV2(fwd.secret, {
          method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
          pathAndQuery: url.pathname + url.search,
          host: headers.get('x-store-domain') ?? '',
          ip: fwd.ip ?? NO_SHOPPER_ADDRESS,
        })
      );
      const relayHost = headers.get(RELAY_HOST_HEADER);
      if (relayHost && fwd.ip !== null) {
        headers.set(
          RELAY_SIG_HEADER,
          await signRelay(fwd.secret, {
            method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
            pathAndQuery: url.pathname + url.search,
            host: relayHost,
            ip: fwd.ip,
          })
        );
      }
    } catch {
      // no v2 = the API forwards the address only and runs every limiter
    }
    // Keep every other init field (Next's `next: { revalidate, tags }` included). A redirect is NOT followed unless the
    // caller asked for it: the signed address must never be carried to whatever host a 3xx names.
    return watchApiRead(true, input, init, () =>
      timeApiFetch(input, apiOrigin, () =>
        inner(input, { ...init, headers, redirect: init?.redirect ?? 'manual' })
      )
    );
  };
  globalThis.fetch = wrapped as typeof fetch;
  return true;
}

/** Run `fn` with this request's client address available to the fetch wrapper. */
export async function withClientAddress<T>(
  request: Request,
  secret: unknown,
  fn: () => Promise<T>
): Promise<T> {
  if (typeof secret !== 'string' || secret.length === 0) return store.run(null, fn);
  // A request with no shopper behind it (background revalidation) forwards no address (the old v1-signed
  // `none` was a replayable limiter bypass, Ruling DO-BUDGET-2). It forwards a request-bound v2 `none` marker, so the API
  // limits it per STORE, not on the egress address every store shares (Ruling DO-BUDGET-2b).
  const ip = request.headers.get('cf-connecting-ip')?.trim();
  if (!ip) return store.run({ ip: null, secret }, fn);
  return store.run({ ip, secret }, fn);
}

/** Test only: undo the install so a test can install against a fresh fake fetch. */
export function __resetForTests(): void {
  installedFor = null;
}
