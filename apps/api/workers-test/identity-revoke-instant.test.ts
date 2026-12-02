/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Decision 36 (server-side sessions with instant revoke), proven on the BUILT Worker: the Store API asks the identity service
 * `isRevoked(sid)` on EVERY request and caches no "live" answer, so a session ended at the source (here: POST /auth/logout, which
 * revokes the identity session) is refused on the very next request with the SAME unexpired access token. Another user's session
 * is untouched. The identity side (revoke flips `revoked_at`) is proven in apps/accounts/test/identity.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { authState, identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const BASE = 'https://api.ebda.app/api/v1';
let ip = 0;
const call = (path: string, token: string, method = 'GET') =>
  e.API.fetch(`${BASE}${path}`, {
    method,
    headers: {
      'cf-connecting-ip': `10.9.2.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    ...(method === 'GET' ? {} : { body: '{}' }),
  });
const codeOf = async (r: Response) =>
  ((await r.clone().json()) as { error?: { code: string } }).error?.code;

describe.skipIf(e.E2E_DB === '1')('identity session revoke is instant on the Store API', () => {
  it('logout ends the session at the source: the same unexpired token is refused on the next request', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const u of ['revocable-m1', 'revocable-m2'])
      await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
    const mine = await identityAccessToken({ sub: 'revocable-m1', stores: [] });
    const other = await identityAccessToken({ sub: 'revocable-m2', stores: [] });

    const before = await call('/auth/me', mine);
    expect(before.status, await before.clone().text()).toBe(200);

    const out = await call('/auth/logout', mine, 'POST');
    expect(out.status, await out.clone().text()).toBe(200);

    const after = await call('/auth/me', mine);
    expect(after.status).toBe(401);
    expect(await codeOf(after)).toBe('TOKEN_REVOKED');

    const untouched = await call('/auth/me', other);
    expect(untouched.status, await untouched.clone().text()).toBe(200);
  }, 60_000);
});
