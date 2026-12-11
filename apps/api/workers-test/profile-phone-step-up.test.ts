/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * PUT /auth/me: the profile phone is a protected identifier (WhatsApp and account messages go there; clearing it revokes the tied
 * consent). Setting, changing or CLEARING it needs a recent sign-in, so an emailed-code session (no auth_time) and a stale one are
 * refused 403 STEP_UP_REQUIRED; a name-only edit stays free on any session. Proven on the BUILT Worker.
 * The accounts stub answers phone '+201001234567' for ids starting 'phoned-' and no phone for the rest (vitest.workers.config.mts).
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
const put = (token: string, body: unknown) =>
  e.API.fetch(`${BASE}/auth/me`, {
    method: 'PUT',
    headers: {
      'cf-connecting-ip': `10.9.1.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const code = async (r: Response) =>
  ((await r.clone().json()) as { error?: { code: string } }).error?.code;

describe.skipIf(e.E2E_DB === '1')('profile phone change: step-up', () => {
  it('phone set / change / clear needs a recent sign-in; name-only does not', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const u of ['phoned-m1', 'nophone-m1'])
      await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
    const now = Math.floor(Date.now() / 1000);
    const tok = (sub: string, o: { authTime?: number; omitAuthTime?: boolean } = {}) =>
      identityAccessToken({ sub, stores: [], ...o });

    const codeSession = await tok('phoned-m1', { omitAuthTime: true });
    const stale = await tok('phoned-m1', { authTime: now - 3 * 3600 });
    const fresh = await tok('phoned-m1');

    // change to a different number
    for (const [label, t] of [
      ['code-only session', codeSession],
      ['stale session', stale],
    ] as const) {
      const r = await put(t, { phone: '+201112223334' });
      expect(r.status, `change ${label}`).toBe(403);
      expect(await code(r), `change ${label}`).toBe('STEP_UP_REQUIRED');
    }
    // clearing the stored number is a change too
    const clear = await put(codeSession, { phone: '' });
    expect(clear.status, 'clear code-only').toBe(403);
    expect(await code(clear), 'clear code-only').toBe('STEP_UP_REQUIRED');
    // setting a number where none is stored is a change
    const setNew = await put(await tok('nophone-m1', { omitAuthTime: true }), {
      phone: '+201112223334',
    });
    expect(setNew.status, 'set new code-only').toBe(403);

    // a fresh sign-in passes
    const ok = await put(fresh, { phone: '+201112223334' });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const okClear = await put(fresh, { phone: '' });
    expect(okClear.status, await okClear.clone().text()).toBe(200);

    // name-only edits are free on every session, with or without the unchanged phone echoed back
    for (const [label, t] of [
      ['code-only', codeSession],
      ['stale', stale],
    ] as const) {
      const n = await put(t, { firstName: 'Nour' });
      expect(n.status, `name ${label}: ${await n.clone().text()}`).toBe(200);
      const echo = await put(t, { firstName: 'Nour', phone: '+201001234567' });
      expect(echo.status, `name+same phone ${label}: ${await echo.clone().text()}`).toBe(200);
    }
    // clearing when nothing is stored is no change
    const noop = await put(await tok('nophone-m1', { omitAuthTime: true }), { phone: '' });
    expect(noop.status, await noop.clone().text()).toBe(200);
  }, 60_000);
});
