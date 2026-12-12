/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * STAMP-CLASSES-1 / AUTH-PASSKEY-1: POST /admin/impersonate and the super-admin refunds (billing/events/:id/refund and
 * .../manual-refund) need a RECENT sign-in on top of the super-admin role. Proven on the BUILT Worker: a stale session is refused
 * 403 STEP_UP_REQUIRED, a fresh one passes the guard, and an impersonated session never reaches the routes.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { accessToken, authState, identityAccessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const BASE = 'https://api.ebda.app/api/v1';
const UNKNOWN = '00000000-0000-4000-8000-0000000000bb';
let ip = 0;
const post = (path: string, token: string, body: unknown) =>
  e.API.fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      'cf-connecting-ip': `10.9.0.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const code = async (r: Response) =>
  ((await r.clone().json()) as { error?: { code: string } }).error?.code;

const ROUTES: Array<[string, string, unknown]> = [
  ['impersonate', '/admin/impersonate', { userId: UNKNOWN }],
  ['refund', `/admin/billing/events/${UNKNOWN}/refund`, { amount: 100, reason: 'test' }],
  [
    'manual-refund',
    `/admin/billing/events/${UNKNOWN}/manual-refund`,
    { kind: 'void', refundDate: '2026-12-01', reference: 'r-1' },
  ],
];

describe.skipIf(e.E2E_DB === '1')('admin impersonate + refunds: step-up (TEN-4)', () => {
  it('stale: 403 STEP_UP_REQUIRED; fresh: past the guard; impersonated: refused by role', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    await authState('user:tv:super-stepup', [['set', 'user:tv:super-stepup', '0', {}]]);
    await authState('user:tv:merchant-imp', [['set', 'user:tv:merchant-imp', '0', {}]]);
    const now = Math.floor(Date.now() / 1000);
    const stale = await identityAccessToken({
      sub: 'super-stepup',
      stores: [],
      pa: 'super_admin',
      authTime: now - 3 * 3600,
    });
    const future = await identityAccessToken({
      sub: 'super-stepup',
      stores: [],
      pa: 'super_admin',
      authTime: now + 3600,
    });
    const fresh = await identityAccessToken({ sub: 'super-stepup', stores: [], pa: 'super_admin' });
    const impersonated = await accessToken({
      userId: 'merchant-imp',
      jti: 'j-imp-1',
      role: 'store_admin',
      impersonatedBy: 'super-stepup',
    });

    for (const [name, path, body] of ROUTES) {
      for (const [label, tok] of [
        ['stale', stale],
        ['future auth_time', future],
      ] as const) {
        const res = await post(path, tok, body);
        expect(res.status, `${name} ${label}`).toBe(403);
        expect(await code(res), `${name} ${label}`).toBe('STEP_UP_REQUIRED');
      }
      const ok = await post(path, fresh, body);
      expect(ok.status, `${name} fresh: ${await ok.clone().text()}`).not.toBe(403);
      expect(await code(ok), name).not.toBe('STEP_UP_REQUIRED');
      if (name === 'impersonate') expect(ok.status).toBe(200); // a fresh sign-in really gets the token
      const imp = await post(path, impersonated, body);
      expect(imp.status, `${name} impersonated`).toBe(403);
      expect(await code(imp), `${name} impersonated`).not.toBe('STEP_UP_REQUIRED');
    }
  }, 60_000);
});
