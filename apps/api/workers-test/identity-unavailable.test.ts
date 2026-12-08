/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The identity service cannot answer during `POST /auth/session`, on the BUILT Worker: the person gets the plain 503 and no
 * session, and the recorded reason (lib/identity-timeout.ts `identityFailureCause`) never reaches the answer.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
let ip = 1;
const openSession = async (sub: string) =>
  e.API.fetch('https://api.ebda.app/api/v1/auth/session', {
    method: 'POST',
    headers: {
      'cf-connecting-ip': `10.9.4.${ip++}`,
      authorization: `Bearer ${await identityAccessToken({ sub, stores: [] })}`,
    },
  });

describe.skipIf(e.E2E_DB === '1')('the identity service cannot answer', () => {
  it('answers the plain 503, opens no session, and another account still signs in', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    const down = await openSession('statefail-m1');
    expect(down.status).toBe(503);
    expect(down.headers.get('set-cookie') ?? '').not.toMatch(/(^|[ ,])token=/);
    expect(await down.json()).toEqual({
      success: false,
      error: { code: 'IDENTITY_UNAVAILABLE', message: 'Sign-in service unavailable, try again' },
    });
    const ok = await openSession('statefine-m1');
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(ok.headers.get('set-cookie') ?? '').toMatch(/(^|[ ,])token=/);
  }, 60_000);
});
