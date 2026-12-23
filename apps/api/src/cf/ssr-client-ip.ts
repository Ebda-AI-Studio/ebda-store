/**
 * Ruling RL-SSR-IP-6: the shopper address a storefront server render forwards, and when it is believed.
 *
 * The storefront Worker (`ebda-web`) fetches this API while it renders a page, from its own egress address.
 * It forwards the shopper's `cf-connecting-ip` as `x-ebda-client-ip`, signed in `x-ebda-ssr-v2` (method + path + query + store host
 * + address + time, see `verifySsrV2`). The older v1 signature (`x-ebda-ssr-auth`, address only) is retired: stripped, never believed.
 *
 * Here, before Express sees anything:
 *  - every forward header is ALWAYS removed;
 *  - the address is honoured only when the signature verifies (constant time), the value is an IP literal,
 *    and the request is a GET/HEAD of one of the anonymous storefront reads in `SSR_FORWARD_ROUTES`;
 *  - X-Forwarded-For is then that address (else `cf-connecting-ip`, else it is DELETED, so a caller can never
 *    type the address `trust proxy` reads).
 * No REVALIDATE_SECRET on the API: nothing is ever believed, and the isolate says so once, loudly.
 */
import { isIP } from '../lib/safe-fetch';

export const CLIENT_IP_HEADER = 'x-ebda-client-ip';
// pq-allow(unused-export): test seam, the retired v1 header name asserted stripped by tests/unit/ssr-client-ip.test.ts
export const SSR_AUTH_HEADER = 'x-ebda-ssr-auth';
/**
 * Set by the storefront's same-origin `/api/v1` proxy (apps/web/src/app/api/v1/[...path]/route.ts) on a BROWSER request it relays
 * (sign-in, refresh, cart, account...). It widens the signed-address rule from the anonymous-read list to any route: without it
 * every shopper's login would share the storefront Worker's egress bucket (the IP-wide auth failure limiter would lock the platform).
 * Only meaningful together with a valid signature; always stripped from the request that reaches Express.
 */
const PROXY_HOP_HEADER = 'x-ebda-proxy-hop';
/** Signed by the storefront for a render with no shopper behind it (background revalidation): no per-address bucket. */
/** v1 `none` is retired (DO-BUDGET-2). Only the v2 signature over `none` is believed, and only as a per-store bucket (DO-BUDGET-2b). */
export const NO_SHOPPER_ADDRESS = 'none';
/** v2: ts.hex(HMAC(HKDF(REVALIDATE_SECRET, info), method|path+query|store host|address|ts)); the only thing that grants {@link TRUSTED_SSR_HEADER}. */
export const SSR_V2_HEADER = 'x-ebda-ssr-v2';
const SSR_V2_MAX_SKEW_MS = 60_000;
const SSR_V2_INFO = 'ebda-ssr-forward.v2';
/**
 * Set by this module (never by a caller: an inbound copy is always removed) when a request has NO client address.
 * Express has no socket address on workerd and would otherwise fall back to one fixed value for every such request;
 * app.ts reads this marker and leaves `req.ip` empty, so the per-address limiters skip it (`noClientIp`).
 */
export const NO_CLIENT_ADDRESS_HEADER = 'x-ebda-no-client-address';
/**
 * Ruling DO-BUDGET-2: set by this module ONLY when the storefront's HMAC verified (never copied from a caller: an inbound copy
 * is always removed). app.ts turns it into membership of {@link trustedSsrRequests} and deletes the header. See
 * `isTrustedSsr` (middleware/public-limiter-keys.ts) for what a trusted render skips and why a caller cannot get there.
 */
export const TRUSTED_SSR_HEADER = 'x-ebda-trusted-ssr';
/** Express requests whose storefront signature verified (set by app.ts from {@link TRUSTED_SSR_HEADER}, Workers only). */
export const trustedSsrRequests = new WeakSet<object>();
/**
 * Ruling DO-BUDGET-2b: set by this module ONLY when a v2 signature over the address `none` verified (a storefront render with no
 * shopper: background revalidation). app.ts deletes it and charges the request to its store's own bucket
 * (`ssrBackgroundOverCap`, middleware/public-limiter-keys.ts), never to the egress address every store shares, never exempt.
 */
export const SSR_BACKGROUND_HEADER = 'x-ebda-ssr-background';
const PUBLIC_PREFIX = '/api/v1/public';

/**
 * Every GET route of the two storefront render routers (`routes/public.routes.ts`, `routes/public-store-layout.routes.ts`,
 * both mounted at /api/v1/public), classified. `forward` = an anonymous read the storefront makes while rendering, charged
 * to the shopper. `own` = the caller's own address is kept (signed-in, per-person, browser-only or preview-token routes).
 * `tests/unit/ssr-client-ip.test.ts` fails when a GET route in either file is missing here.
 */
export const SSR_FORWARD_ROUTES: Readonly<Record<string, 'forward' | 'own'>> = {
  '/health': 'own',
  '/products': 'forward',
  '/products/:slugOrId': 'forward',
  '/size-charts': 'forward',
  '/feed/products.json': 'forward',
  '/feed/google.xml': 'forward',
  '/feed/meta.xml': 'forward',
  '/feed/tiktok.csv': 'forward',
  '/categories': 'forward',
  '/tags': 'forward',
  '/redirects/resolve': 'forward',
  '/qr/scan': 'own', // writes a counter: never forwarded, never exempt (DO-BUDGET-2)
  '/stores': 'forward',
  '/stores/:slugOrId': 'forward',
  '/store/resolve': 'forward',
  '/stores/:storeId/layout': 'forward',
  '/stores/:storeId/pages/:kind': 'forward',
  '/stores/:storeId/testimonials': 'forward',
  '/stores/:storeId/builder-preview': 'own',
  '/cart': 'own',
  '/cart/whatsapp-optin': 'own',
  '/customers/me/reorder': 'own',
  '/orders': 'own',
  // The guest order-status page (/o/<token>) renders it server-side: charged to the shopper's own address, one bucket each (Ruling WA-COD-V2-2).
  '/order-status/:token': 'forward',
  '/orders/:id': 'own',
  '/orders/:id/invoice': 'own',
  '/:storeId/search/suggest': 'own',
  '/:storeId/wishlist/:userId': 'own',
  '/reviews/can-submit': 'own',
};

function routeRegex(route: string): RegExp {
  const body = route
    .split('/')
    .map(seg => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${PUBLIC_PREFIX.replace(/\//g, '\\/')}${body}\\/?$`);
}

const FORWARD_PATTERNS = Object.entries(SSR_FORWARD_ROUTES)
  .filter(([, kind]) => kind === 'forward')
  .map(([route]) => routeRegex(route));

/** A GET/HEAD of an anonymous storefront read: the only requests a forwarded address may be honoured on. */
export function isForwardableRead(method: string, pathname: string): boolean {
  const m = method.toUpperCase();
  if (m !== 'GET' && m !== 'HEAD') return false;
  return FORWARD_PATTERNS.some(re => re.test(pathname));
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Verify the v2 per-request signature (constant-time WebCrypto `verify`). It binds method, path + query, the store host header,
 * the client address and a timestamp inside +-60 s, under a key derived from the secret (HKDF-SHA256), so it cannot be moved to
 * another request, replayed later, or produced from a leaked revalidate token alone.
 */
async function verifySsrV2(
  secret: string,
  header: string,
  parts: { method: string; pathAndQuery: string; host: string; ip: string },
  now = Date.now()
): Promise<boolean> {
  const m = /^(\d{10,16})\.([0-9a-f]{64})$/i.exec(header);
  if (!m) return false;
  const ts = Number(m[1]);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > SSR_V2_MAX_SKEW_MS) return false;
  const mac = hexToBytes(m[2]);
  if (!mac) return false;
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'HKDF',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(SSR_V2_INFO),
    },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['verify']
  );
  const msg = `ebda-ssr-forward.v2\n${parts.method.toUpperCase()}\n${parts.pathAndQuery}\n${parts.host.toLowerCase()}\n${parts.ip}\n${ts}`;
  return crypto.subtle.verify('HMAC', key, mac, new TextEncoder().encode(msg));
}

/**
 * Row 765: the storefront relay (`/api/v1`, apps/web) names the host it answers the browser from (`x-ebda-relay-host`) and signs it
 * (`x-ebda-relay-sig` = "<ts>.<hex HMAC>" over method + path + query + relay host + shopper address + time, under its OWN HKDF key
 * so a v2 signature can never be passed off as one). A request that verifies carries {@link RELAY_VERIFIED_HEADER} to Express
 * (set here only; every inbound copy of the three headers is removed first). Only POST /auth/refresh reads it, to let a legacy
 * body token install cookies on the host that served the page. The check is WebCrypto `verify`, constant time.
 */
export const RELAY_HOST_HEADER = 'x-ebda-relay-host';
export const RELAY_SIG_HEADER = 'x-ebda-relay-sig';
export const RELAY_VERIFIED_HEADER = 'x-ebda-relay-verified';
export const RELAY_INFO = 'ebda-relay-hop.v1';
/** Express requests whose relay signature verified, mapped to the relay host it bound (set by app.ts from the header, Workers only). */
export const relayVerifiedHosts = new WeakMap<object, string>();

// pq-allow(unused-export): test seam, imported by tests/unit/relay-migration.test.ts (the 60 s expiry is asserted on it)
export async function verifyRelaySig(
  secret: string,
  header: string,
  parts: { method: string; pathAndQuery: string; host: string; ip: string },
  now = Date.now()
): Promise<boolean> {
  const m = /^(\d{10,16})\.([0-9a-f]{64})$/i.exec(header);
  if (!m || !parts.host) return false;
  const ts = Number(m[1]);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > SSR_V2_MAX_SKEW_MS) return false;
  const mac = hexToBytes(m[2]);
  if (!mac) return false;
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'HKDF',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(RELAY_INFO),
    },
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['verify']
  );
  const msg = `${RELAY_INFO}\n${parts.method.toUpperCase()}\n${parts.pathAndQuery}\n${parts.host.toLowerCase()}\n${parts.ip}\n${ts}`;
  return crypto.subtle.verify('HMAC', key, mac, new TextEncoder().encode(msg));
}

let warnedNoSecret = false;

/**
 * True exactly once per isolate when REVALIDATE_SECRET is missing: the caller logs it (worker.ts, a literal message),
 * because without it every storefront render shares the storefront Worker's bucket again.
 */
export function shouldWarnNoSecret(secret: unknown): boolean {
  if (warnedNoSecret || (typeof secret === 'string' && secret.length > 0)) return false;
  warnedNoSecret = true;
  return true;
}

export interface ClientAddress {
  /** The request with both forward headers removed and X-Forwarded-For set to `ip` (or deleted). */
  request: Request;
  /** The address every per-IP limiter must key on, or null when there is none. */
  ip: string | null;
  /** True when the address came from a verified storefront forward. */
  forwarded: boolean;
}

/** Strip, verify and apply. Never throws; any doubt falls back to the address Cloudflare saw. */
export async function resolveClientAddress(
  incoming: Request,
  secret: unknown
): Promise<ClientAddress> {
  const claimed = incoming.headers.get(CLIENT_IP_HEADER)?.trim() ?? '';
  const seen = incoming.headers.get('cf-connecting-ip')?.trim() || null;
  const headers = new Headers(incoming.headers);
  headers.delete(CLIENT_IP_HEADER);
  headers.delete(SSR_AUTH_HEADER);
  headers.delete(NO_CLIENT_ADDRESS_HEADER);
  headers.delete(TRUSTED_SSR_HEADER);
  headers.delete(SSR_V2_HEADER);
  headers.delete(SSR_BACKGROUND_HEADER);
  headers.delete(PROXY_HOP_HEADER);
  headers.delete(RELAY_HOST_HEADER);
  headers.delete(RELAY_SIG_HEADER);
  headers.delete(RELAY_VERIFIED_HEADER);
  const v2 = incoming.headers.get(SSR_V2_HEADER)?.trim() ?? '';
  const url = new URL(incoming.url);
  // A browser request relayed by the storefront's same-origin proxy: its signed address is honoured on ANY route (sign-in,
  // refresh, account...), but it is never a trusted render: no exemption from any limiter (DO-BUDGET-2).
  const proxied = incoming.headers.get(PROXY_HOP_HEADER) === '1';
  const forwardable = isForwardableRead(incoming.method, url.pathname);

  let ip = seen;
  let forwarded = false;
  if (
    claimed &&
    typeof secret === 'string' &&
    secret.length > 0 &&
    isIP(claimed) !== 0 &&
    (proxied || forwardable)
  ) {
    try {
      // v1 is RETIRED (register row 766): its signature covered the address only, so a captured one could be replayed on any route
      // once the proxy-hop flag widened where a forwarded address is believed. Only the v2 signature (method + path + query + store
      // host + address + time) is honoured; `x-ebda-ssr-auth` is still stripped above and ignored here. The storefront sends v2 on
      // every API fetch next to it (apps/web/ssr-client-address.ts), so nothing depends on v1.
      let ok = false;
      if (
        v2 &&
        (await verifySsrV2(secret, v2, {
          method: incoming.method,
          pathAndQuery: url.pathname + url.search,
          host: incoming.headers.get('x-store-domain') ?? '',
          ip: claimed,
        }))
      ) {
        ok = true;
        if (forwardable && !proxied) headers.set(TRUSTED_SSR_HEADER, '1');
      }
      if (ok) {
        ip = claimed;
        forwarded = true;
      }
      // Row 765: the relay's own host-bound signature (separate key, separate header). Only a relayed browser request can carry it.
      const relayHost = incoming.headers.get(RELAY_HOST_HEADER)?.trim().toLowerCase() ?? '';
      const relaySig = incoming.headers.get(RELAY_SIG_HEADER)?.trim() ?? '';
      if (
        ok &&
        proxied &&
        relayHost &&
        relaySig &&
        (await verifyRelaySig(secret, relaySig, {
          method: incoming.method,
          pathAndQuery: url.pathname + url.search,
          host: relayHost,
          ip: claimed,
        }))
      ) {
        headers.set(RELAY_VERIFIED_HEADER, relayHost);
      }
    } catch {
      // a WebCrypto failure is a "no": the address Cloudflare saw stands
    }
  }
  if (
    !claimed &&
    v2 &&
    typeof secret === 'string' &&
    secret.length > 0 &&
    !proxied &&
    forwardable
  ) {
    try {
      // No shopper: the v2 marker signs the literal address `none`. The egress address Cloudflare saw is NOT used as a key.
      if (
        await verifySsrV2(secret, v2, {
          method: incoming.method,
          pathAndQuery: url.pathname + url.search,
          host: incoming.headers.get('x-store-domain') ?? '',
          ip: NO_SHOPPER_ADDRESS,
        })
      ) {
        ip = null;
        headers.set(SSR_BACKGROUND_HEADER, '1');
      }
    } catch {
      // a "no": today's fallback (the address Cloudflare saw) stands
    }
  }
  const hadInternal =
    incoming.headers.has(SSR_BACKGROUND_HEADER) ||
    incoming.headers.has(CLIENT_IP_HEADER) ||
    incoming.headers.has(SSR_AUTH_HEADER) ||
    incoming.headers.has(NO_CLIENT_ADDRESS_HEADER) ||
    incoming.headers.has(TRUSTED_SSR_HEADER) ||
    incoming.headers.has(SSR_V2_HEADER) ||
    incoming.headers.has(PROXY_HOP_HEADER) ||
    incoming.headers.has(RELAY_HOST_HEADER) ||
    incoming.headers.has(RELAY_SIG_HEADER) ||
    incoming.headers.has(RELAY_VERIFIED_HEADER);
  if (ip && !hadInternal && !forwarded && incoming.headers.get('x-forwarded-for') === ip) {
    return { request: incoming, ip, forwarded };
  }
  if (ip) {
    headers.set('x-forwarded-for', ip);
  } else {
    headers.delete('x-forwarded-for');
    headers.set(NO_CLIENT_ADDRESS_HEADER, '1');
  }
  return { request: new Request(incoming, { headers }), ip, forwarded };
}

/** Test only. */
export function __resetSsrClientIpForTests(): void {
  warnedNoSecret = false;
}
