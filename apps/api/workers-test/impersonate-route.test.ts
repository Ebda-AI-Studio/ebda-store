/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * POST /admin/impersonate and POST /auth/impersonation/end on the BUILT Worker: every use and every end leaves an audit row, a
 * super admin, a suspended and a deleted account are refused with no token, and the token dies after one hour.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { authState, identityAccessToken } from './helpers';
import { TEST_PASSWORD_HASH } from './fixtures/test-password-hash';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: D1Database;
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      authOp(store: string, op: string, json: string): Promise<{ ok: boolean; json: string }>;
    };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  JWT_SECRET: string;
  E2E_DB: string;
};
const BASE = 'https://api.ebda.app/api/v1';
const ADMIN = 'super-imp-route';
// The id prefixes are read by the accounts stub (vitest.workers.config.mts).
const MERCHANT = 'aaaaaaaa-0000-4000-8000-000000000001';
const SUPER_TARGET = '5afe0000-0000-4000-8000-000000000001';
const SUSPENDED = '50500ff0-0000-4000-8000-000000000001';
const SHOPPER = 'c0c0c0c0-0000-4000-8000-000000000001';
const STORE = '41111111-1111-4111-8111-111111111111';

let ip = 0;
const call = (path: string, token: string, body?: unknown) =>
  e.API.fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'cf-connecting-ip': `10.83.0.${ip++ & 255}`,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
type Body = { data?: Record<string, any>; error?: { code?: string } };
const impersonate = async (admin: string, userId: string) => {
  const res = await call('/admin/impersonate', admin, { userId });
  const body = (await res.json()) as Body;
  return { status: res.status, code: body.error?.code, data: body.data };
};
const session = (token: string) => call('/realtime/session', token);
const rows = async (action: string, targetId: string) =>
  (
    await e.PLATFORM_DB.prepare(
      'SELECT actor_id, meta FROM platform_audit_log WHERE action = ?1 AND target_id = ?2'
    )
      .bind(action, targetId)
      .all<{ actor_id: string; meta: string }>()
  ).results;

const unb64 = (s: string) => JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
const b64 = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** The issued token's own claims signed again, with only `exp` chosen: how to reach the far side of the hour without waiting. */
async function resign(token: string, exp: number): Promise<string> {
  const [header, payload] = token.split('.') as [string, string];
  const body = b64(JSON.stringify({ ...unb64(payload), exp }));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(e.JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${b64(String.fromCharCode(...new Uint8Array(sig)))}`;
}

const doOp = async (op: string, args: unknown) => {
  const r = await e.STORE_DO.get(e.STORE_DO.idFromName(STORE)).authOp(
    STORE,
    op,
    JSON.stringify(args)
  );
  expect(r.ok, `${op}: ${JSON.stringify(r)}`).toBe(true);
};

describe.skipIf(e.E2E_DB === '1')('admin impersonation: record, end, refusals, one hour', () => {
  let admin = '';

  beforeAll(async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const key of ['billing', 'access', 'platform', 'audit'])
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`imp-marker-${key}`, `platform_cutover.${key}`)
        .run();
    for (const u of [ADMIN, MERCHANT, SHOPPER])
      await authState(`user:tv:${u}`, [['set', `user:tv:${u}`, '0', {}]]);
    admin = await identityAccessToken({ sub: ADMIN, stores: [], pa: 'super_admin' });
  }, 90_000);

  it('records every use, with who and whom', async () => {
    expect((await impersonate(admin, MERCHANT)).status).toBe(200);
    expect((await impersonate(admin, MERCHANT)).status).toBe(200);
    const written = await rows('admin.impersonate', MERCHANT);
    expect(written).toHaveLength(2);
    for (const r of written) {
      expect(r.actor_id).toBe(ADMIN);
      expect(r.meta).toContain(`${MERCHANT}@exit-test.invalid`);
    }
  });

  it('end: records it, and that token stops working', async () => {
    const token = (await impersonate(admin, MERCHANT)).data!.accessToken as string;
    expect((await session(token)).status).toBe(200);

    const end = await call('/auth/impersonation/end', token, {});
    expect(end.status, await end.clone().text()).toBe(200);
    const written = await rows('admin.impersonate.end', MERCHANT);
    expect(written).toHaveLength(1);
    expect(written[0]!.actor_id).toBe(ADMIN);
    expect((await session(token)).status).toBe(401);
  });

  it('end: an ordinary session cannot use it, and nothing is recorded', async () => {
    const res = await call('/auth/impersonation/end', admin, {});
    expect(res.status).toBe(400);
    expect(((await res.json()) as Body).error?.code).toBe('NOT_IMPERSONATING');
    expect(await rows('admin.impersonate.end', ADMIN)).toHaveLength(0);
  });

  it.each([
    ['another super admin', SUPER_TARGET, 'FORBIDDEN'],
    ['a suspended account', SUSPENDED, 'ACCOUNT_SUSPENDED'],
  ])('refuses %s: no token, no record', async (_n, target, code) => {
    const res = await impersonate(admin, target);
    expect(res.status).toBe(403);
    expect(res.code).toBe(code);
    expect(res.data).toBeUndefined();
    expect(await rows('admin.impersonate', target)).toHaveLength(0);
  });

  it('refuses a deleted shopper: no token, no record', async () => {
    await e.PLATFORM_DB.prepare(
      "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend) VALUES (?1, 'imp-a', 'imp-a', 'owner-imp', 'do')"
    )
      .bind(STORE)
      .run();
    await e.PLATFORM_DB.prepare(
      `INSERT OR REPLACE INTO system_settings (id, key, value, category, is_public) VALUES (?1, ?2, '{"on":true}', 'cutover', 0)`
    )
      .bind(`m-${STORE}`, `customer_auth_cutover.${STORE}`)
      .run();
    await doOp('register', {
      id: SHOPPER,
      email: `${SHOPPER}@exit-test.invalid`,
      passwordHash: TEST_PASSWORD_HASH,
      firstName: 'Sho',
      lastName: 'Pper',
      verification: { tokenHash: 'v-imp', expiresAt: Date.now() + 3_600_000, rowId: 'v-imp' },
    });
    await e.PLATFORM_DB.prepare(
      "INSERT OR REPLACE INTO entity_index (kind, id, store_id) VALUES ('customer', ?1, ?2)"
    )
      .bind(SHOPPER, STORE)
      .run();

    // The same account is reachable before it is deleted, so the refusal below is the deletion's.
    await doOp('verifyEmail', { tokenHash: 'v-imp' });
    const live = await impersonate(admin, SHOPPER);
    expect(live.status, live.code).toBe(200);

    await doOp('softDelete', { userId: SHOPPER });
    const gone = await impersonate(admin, SHOPPER);
    expect(gone.status).toBe(410);
    expect(gone.code).toBe('USER_DELETED');
    expect(gone.data).toBeUndefined();
    expect(await rows('admin.impersonate', SHOPPER)).toHaveLength(1); // only the live use
  }, 60_000);

  it('the token lasts one hour and no longer', async () => {
    const issued = await impersonate(admin, MERCHANT);
    expect(issued.data!.expiresIn).toBe(3600);
    const token = issued.data!.accessToken as string;
    const claims = unb64(token.split('.')[1]!) as { iat: number; exp: number };
    expect(claims.exp - claims.iat).toBe(3600);

    const now = Math.floor(Date.now() / 1000);
    expect((await session(await resign(token, claims.exp))).status).toBe(200); // the re-signing itself is accepted
    expect((await session(await resign(token, now - 60))).status).toBe(401);
  });
});
