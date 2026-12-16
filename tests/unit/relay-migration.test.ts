/**
 * Row 765: the one new way a refresh token in the BODY may install session cookies (the legacy-token migration), and everything that
 * keeps it narrow:
 *  - the storefront relay (`/api/v1`) names its own host and the fetch wrapper signs it (own HKDF key, 60 s, request-bound);
 *  - the API verifies it in constant time before Express and exposes the host only to POST /auth/refresh;
 *  - the browser's Origin must equal that host (a cross-site page keeps its own foreign Origin through the relay);
 *  - login, register and mfa never read it; one token = one use is the existing rotation (tests/integration/refresh-token-rotation.test.ts,
 *    "a replay OUTSIDE the grace window still revokes the whole family").
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CLIENT_IP_HEADER,
  RELAY_HOST_HEADER,
  RELAY_SIG_HEADER,
  RELAY_VERIFIED_HEADER,
  resolveClientAddress,
  verifyRelaySig,
} from '@api/cf/ssr-client-ip';
import {
  legacyRefreshOutcome,
  refreshAnswerData,
  relayMayInstallCookies,
} from '@api/lib/relay-migration';
import {
  __resetForTests as resetStorefront,
  installApiFetchForwarding,
  signRelay,
  withClientAddress,
} from '../../apps/web/ssr-client-address';
import { buildUpstreamHeaders, rewriteSetCookie } from '../../apps/web/src/lib/auth-proxy';

const ROOT = join(__dirname, '../..');
const SECRET = 'test-revalidate-secret';
const API = 'https://api.ebda.app';
const PAGE_HOST = 'shop.example.com';
const SHOPPER = '203.0.113.7';

describe('relayMayInstallCookies: Origin must equal the verified relay host', () => {
  const base = { verifiedHost: PAGE_HOST, production: true };
  it('accepts the page host itself (custom domain, and a <slug>.myebda.com host)', () => {
    expect(relayMayInstallCookies({ ...base, origin: `https://${PAGE_HOST}` })).toBe(true);
    expect(
      relayMayInstallCookies({
        verifiedHost: 'amelia.myebda.com',
        origin: 'https://amelia.myebda.com',
        production: true,
      })
    ).toBe(true);
  });
  it.each([
    ['a sibling host on the same platform', 'https://other.myebda.com'],
    ['a cross-site page', 'https://evil.example'],
    ['a look-alike suffix', `https://${PAGE_HOST}.evil.example`],
    ['http in production', `http://${PAGE_HOST}`],
    ['no Origin', undefined],
    ['junk', 'not a url'],
  ])('refuses %s', (_l, origin) => {
    expect(relayMayInstallCookies({ ...base, origin })).toBe(false);
  });
  it('refuses when the relay signature did not verify (no host)', () => {
    expect(
      relayMayInstallCookies({
        verifiedHost: undefined,
        origin: `https://${PAGE_HOST}`,
        production: true,
      })
    ).toBe(false);
  });
});

describe('legacyRefreshOutcome: every body-token refresh is counted, and the equal-token cohort migrates too', () => {
  it('a body token that EQUALS the refresh cookie (the iOS cohort that already has both) answers already_cookie through the relay, so the client drops its copy', () => {
    expect(
      legacyRefreshOutcome({ presentedInBody: 'rt-1', cookieRefreshToken: 'rt-1', relayOk: true })
    ).toEqual({
      viaRelay: true,
      outcome: 'already_cookie',
    });
  });
  it('a different body token through the relay is migrated', () => {
    expect(
      legacyRefreshOutcome({ presentedInBody: 'rt-1', cookieRefreshToken: 'rt-0', relayOk: true })
    ).toEqual({
      viaRelay: true,
      outcome: 'migrated',
    });
    expect(
      legacyRefreshOutcome({
        presentedInBody: 'rt-1',
        cookieRefreshToken: undefined,
        relayOk: true,
      }).outcome
    ).toBe('migrated');
  });
  it('without a verified relay (equal or not) the token stays a body token and is counted as body_only: the client keeps its copy', () => {
    for (const cookieRefreshToken of ['rt-1', 'rt-0', undefined])
      expect(
        legacyRefreshOutcome({ presentedInBody: 'rt-1', cookieRefreshToken, relayOk: false })
      ).toEqual({
        viaRelay: false,
        outcome: 'body_only',
      });
  });
  it('a cookie-only refresh is not a legacy refresh: nothing is counted', () => {
    expect(
      legacyRefreshOutcome({
        presentedInBody: undefined,
        cookieRefreshToken: 'rt-1',
        relayOk: true,
      })
    ).toEqual({
      viaRelay: false,
      outcome: null,
    });
  });
  it('the route uses it for the cookies, the answer and the log', () => {
    const routes = readFileSync(join(ROOT, 'apps/api/src/routes/auth.routes.ts'), 'utf8');
    expect(routes).toContain('legacyRefreshOutcome({');
    expect(routes).toMatch(/data: refreshAnswerData\(\{\s*viaRelay,/);
  });
});

describe('deploy skew: a storefront tab loaded BEFORE this change keeps its session through a migrated refresh', () => {
  const tokens = { accessToken: 'at-new', refreshToken: 'rt-new' };
  /** The pre-deploy client's refresh parser (apps/web api.ts at 87449079a8, simplified): it stores the pair the answer carries and has no idea what `migrated` is. */
  function oldClientParse(answer: Record<string, unknown>, store: Record<string, string>) {
    if (answer.refreshToken) store.refreshToken = String(answer.refreshToken);
    if (answer.accessToken) store.accessToken = String(answer.accessToken);
    return store;
  }
  it('the relay-migrated answer still carries the rotated pair next to migrated:true, so the old script stays signed in', () => {
    const answer = refreshAnswerData({
      viaRelay: true,
      presentedInBody: true,
      tokens,
      csrfToken: 'c',
      staleBodyToken: false,
    });
    expect(answer).toMatchObject({ migrated: true, refreshed: true, csrfToken: 'c', ...tokens });
    // the old script's keys are the NEW tokens, not the revoked ones: its next refresh works
    expect(oldClientParse(answer, { refreshToken: 'rt-old', accessToken: 'at-old' })).toEqual({
      refreshToken: 'rt-new',
      accessToken: 'at-new',
    });
  });
  it('the new script ignores the pair and drops its keys on migrated:true (client test: web-no-token-in-localstorage.test.ts)', () => {
    const answer = refreshAnswerData({
      viaRelay: true,
      presentedInBody: true,
      tokens,
      csrfToken: 'c',
      staleBodyToken: false,
    });
    expect(answer.migrated).toBe(true);
  });
  it('a body token without the relay lane answers the pair and no migrated flag; a cookie-only refresh never gets a token', () => {
    const body = refreshAnswerData({
      viaRelay: false,
      presentedInBody: true,
      tokens,
      csrfToken: 'c',
      staleBodyToken: false,
    });
    expect(body).toMatchObject(tokens);
    expect(body).not.toHaveProperty('migrated');
    const cookie = refreshAnswerData({
      viaRelay: false,
      presentedInBody: false,
      tokens,
      csrfToken: 'c',
      staleBodyToken: true,
    });
    expect(cookie).toEqual({ csrfToken: 'c', refreshed: true, staleRefreshToken: true });
    expect(cookie).not.toHaveProperty('refreshToken');
    expect(cookie).not.toHaveProperty('accessToken');
  });
});

describe('the relay signs its host; the API verifies it (constant time, request-bound, 60 s)', () => {
  const realFetch = globalThis.fetch;
  const seen: Array<{ url: string; method: string; headers: Headers }> = [];
  beforeAll(() => {
    resetStorefront();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen.push({ url, method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
      return new Response('ok');
    }) as typeof fetch;
    installApiFetchForwarding(API);
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    resetStorefront();
  });

  /** What the relay sends for a browser POST on `PAGE_HOST`, exactly as route.ts builds it (browser-supplied relay headers included). */
  async function relayed(
    path = '/api/v1/auth/refresh',
    browserHeaders: Record<string, string> = {},
    host = PAGE_HOST
  ) {
    seen.length = 0;
    const page = new Request(`https://${host}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'cf-connecting-ip': SHOPPER, origin: `https://${host}`, ...browserHeaders },
    });
    const upstream = buildUpstreamHeaders(page.headers, `https://${host}`, host);
    await withClientAddress(page, SECRET, () =>
      fetch(`${API}${path}`, { method: 'POST', headers: upstream })
    );
    return seen[0]!;
  }
  const atApi = (
    sent: { url: string; method: string; headers: Headers },
    extra: Record<string, string> = {}
  ) => {
    const headers = new Headers(sent.headers);
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
    headers.set('cf-connecting-ip', '198.51.100.9');
    return new Request(sent.url, { method: sent.method, headers });
  };

  it('a relayed refresh on the page host verifies and names that host (the Set-Cookie host is the page host)', async () => {
    const sent = await relayed();
    expect(sent.headers.get(RELAY_HOST_HEADER)).toBe(PAGE_HOST);
    expect(sent.headers.get(RELAY_SIG_HEADER)).toMatch(/^\d+\.[0-9a-f]{64}$/);
    const r = await resolveClientAddress(atApi(sent), SECRET);
    expect(r.forwarded).toBe(true);
    expect(r.request.headers.get(RELAY_VERIFIED_HEADER)).toBe(PAGE_HOST);
    // and the cookie the relay re-issues for it carries no Domain: it belongs to this host only
    expect(
      rewriteSetCookie(
        'refresh_token=x; Domain=api.ebda.app; Path=/; HttpOnly; SameSite=None; Secure',
        true
      )
    ).not.toMatch(/domain=/i);
  });

  it('the browser cannot supply the relay headers: the relay overwrites them with the host it served', async () => {
    const sent = await relayed('/api/v1/auth/refresh', {
      [RELAY_HOST_HEADER]: 'victim.example.com',
      [RELAY_SIG_HEADER]: `${Date.now()}.${'ab'.repeat(32)}`,
      [RELAY_VERIFIED_HEADER]: 'victim.example.com',
    });
    expect(sent.headers.get(RELAY_HOST_HEADER)).toBe(PAGE_HOST);
    expect(sent.headers.has(RELAY_VERIFIED_HEADER)).toBe(false);
  });

  it('the API never believes a forged marker or a request that did not come through the relay', async () => {
    const sent = await relayed();
    const noRelayHeaders = new Headers(sent.headers);
    noRelayHeaders.delete(RELAY_HOST_HEADER);
    noRelayHeaders.delete(RELAY_SIG_HEADER);
    const direct = await resolveClientAddress(
      new Request(sent.url, {
        method: 'POST',
        headers: new Headers({
          ...Object.fromEntries(noRelayHeaders),
          [RELAY_VERIFIED_HEADER]: PAGE_HOST,
        }),
      }),
      SECRET
    );
    expect(direct.request.headers.has(RELAY_VERIFIED_HEADER)).toBe(false);
    // a request with no proxy-hop flag is not a relayed browser request
    const noHop = await resolveClientAddress(atApi(sent, { 'x-ebda-proxy-hop': '0' }), SECRET);
    expect(noHop.request.headers.has(RELAY_VERIFIED_HEADER)).toBe(false);
  });

  it.each([
    ['another host', { [RELAY_HOST_HEADER]: 'other.example.com' }],
    ['no signature', { [RELAY_SIG_HEADER]: '' }],
    ['a signature for another path', null],
    ['another secret', null],
  ])('refuses %s', async (label, extra) => {
    const sent = await relayed();
    let req: Request;
    if (extra) req = atApi(sent, extra);
    else if (label.includes('path'))
      req = new Request(sent.url.replace('/auth/refresh', '/auth/login'), {
        method: 'POST',
        headers: atApi(sent).headers,
      });
    else req = atApi(sent);
    const secret = label.includes('secret') ? 'another-secret' : SECRET;
    const r = await resolveClientAddress(req, secret);
    expect(r.request.headers.has(RELAY_VERIFIED_HEADER)).toBe(false);
  });

  it('the signature expires after 60 s and cannot be moved to another address', async () => {
    const now = Date.now();
    const parts = {
      method: 'POST',
      pathAndQuery: '/api/v1/auth/refresh',
      host: PAGE_HOST,
      ip: SHOPPER,
    };
    const sig = await signRelay(SECRET, parts, now);
    expect(await verifyRelaySig(SECRET, sig, parts, now + 30_000)).toBe(true);
    expect(await verifyRelaySig(SECRET, sig, parts, now + 61_000)).toBe(false);
    expect(await verifyRelaySig(SECRET, sig, { ...parts, ip: '203.0.113.8' }, now)).toBe(false);
    expect(await verifyRelaySig(SECRET, sig, { ...parts, host: 'other.example.com' }, now)).toBe(
      false
    );
  });

  it('a v2 render signature is not a relay signature (separate key)', async () => {
    const sent = await relayed();
    const v2 = sent.headers.get('x-ebda-ssr-v2')!;
    expect(sent.headers.get(CLIENT_IP_HEADER)).toBe(SHOPPER);
    const r = await resolveClientAddress(atApi(sent, { [RELAY_SIG_HEADER]: v2 }), SECRET);
    expect(r.request.headers.has(RELAY_VERIFIED_HEADER)).toBe(false);
  });
});

describe('only the refresh route reads the verified host', () => {
  const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
  it('relayVerifiedHosts is read in auth.routes.ts exactly once, inside POST /refresh', () => {
    const routes = read('apps/api/src/routes/auth.routes.ts');
    expect(routes.match(/relayVerifiedHosts\.get\(/g)?.length).toBe(1);
    const refreshStart = routes.indexOf("router.post('/refresh'");
    const use = routes.indexOf('relayVerifiedHosts.get(');
    const nextRoute = routes.indexOf('router.post(', refreshStart + 10);
    expect(use).toBeGreaterThan(refreshStart);
    expect(nextRoute === -1 || use < nextRoute).toBe(true);
  });
  it('nothing else in the API reads it', () => {
    for (const f of [
      'apps/api/src/routes/auth-mfa.routes.ts',
      'apps/api/src/services/auth.service.ts',
    ]) {
      try {
        expect(read(f)).not.toContain('relayVerifiedHosts');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
  });
  it('the relay route passes the request host (the page host), and the telemetry names no token', () => {
    const route = read('apps/web/src/app/api/v1/[...path]/route.ts');
    expect(route).toContain('buildUpstreamHeaders(request.headers, storefrontOrigin, host)');
    const routes = read('apps/api/src/routes/auth.routes.ts');
    const log = routes.slice(
      routes.indexOf("event: 'legacy_body_token_refresh'"),
      routes.indexOf("event: 'legacy_body_token_refresh'") + 160
    );
    expect(log).toContain('outcome: legacyOutcome');
    expect(log).not.toMatch(/token:|presented|refreshToken/);
  });
});
