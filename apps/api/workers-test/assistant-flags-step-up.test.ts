/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The platform assistant switches (global kill / mode, per-product kill, killed tools) change what EVERY merchant's assistant may do, so
 * PUT /admin/assistant/flags needs a RECENT sign-in on top of the super-admin role (TEN-4 step-up), on the BUILT Worker with the real
 * platform D1: a stale session is refused 403 STEP_UP_REQUIRED and writes NOTHING; a fresh one writes and the read shows it.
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
const call = (method: string, token: string, body?: unknown) =>
  e.API.fetch(`${BASE}/admin/assistant/flags`, {
    method,
    headers: {
      'cf-connecting-ip': `10.8.0.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = async (r: Response) =>
  (await r.json()) as { success: boolean; data?: any; error?: { code: string } };

describe.skipIf(e.E2E_DB === '1')('assistant flags: step-up on save (TEN-4)', () => {
  it('a stale super-admin session cannot save (403 STEP_UP_REQUIRED, nothing written); a fresh one can', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    await authState('user:tv:super-flags', [['set', 'user:tv:super-flags', '0', {}]]);
    const now = Math.floor(Date.now() / 1000);
    const stale = await identityAccessToken({
      sub: 'super-flags',
      stores: [],
      pa: 'super_admin',
      authTime: now - 3 * 3600,
    });
    const fresh = await identityAccessToken({ sub: 'super-flags', stores: [], pa: 'super_admin' });

    const before = await json(await call('GET', stale)); // reads need no step-up
    expect(before.success).toBe(true);

    const refused = await call('PUT', stale, {
      global: { kill: true },
      killedTools: ['list_orders'],
    });
    expect(refused.status).toBe(403);
    expect((await json(refused)).error?.code).toBe('STEP_UP_REQUIRED');
    expect((await json(await call('GET', fresh))).data).toEqual(before.data);

    const ok = await call('PUT', fresh, { global: { kill: true }, killedTools: ['list_orders'] });
    expect(ok.status, JSON.stringify(await ok.clone().json())).toBe(200);
    const after = (await json(await call('GET', fresh))).data;
    expect(after.global.kill).toBe(true);
    expect(after.killedTools).toEqual(['list_orders']);
  });
});
