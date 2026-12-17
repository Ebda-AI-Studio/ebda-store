/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * PUT /auth/me for a shopper (Ruling SHOPPER-PHONE-PROOF-1): changing or clearing a STORED phone number needs the step-up the
 * passkey page already uses; name edits and adding a first number stay free. Proven on the BUILT Worker with the shopper in the
 * StoreDO, from both kinds of storefront host.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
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
  E2E_DB: string;
};
const A = '31111111-1111-4111-8111-111111111111';
const B = '32222222-2222-4222-8222-222222222222';
const PW = 'Passw0rd!xyz';
const SLUG_HOST = 'https://phone-a.ebda.app';
const OWN_HOST = 'https://phone-a-shop.example';
const FIRST = '+201001234567';
const OTHER = '+201112223334';

type Body = { data?: Record<string, any>; error?: { code?: string } };
let ip = 0;
async function send(
  method: string,
  path: string,
  body: unknown,
  s?: Session,
  origin = SLUG_HOST
): Promise<{ status: number; code?: string; data: Record<string, any>; setCookie: string[] }> {
  const r = await e.API.fetch(`https://api.ebda.app/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': `10.9.2.${ip++ & 255}`,
      origin,
      ...(s
        ? {
            authorization: `Bearer ${s.token}`,
            'x-session-id': s.sid,
            'x-csrf-token': s.csrf,
          }
        : {}),
    },
    body: JSON.stringify(body),
  });
  const json = (await r.json()) as Body;
  return {
    status: r.status,
    code: json.error?.code,
    data: json.data ?? {},
    setCookie: r.headers.getSetCookie(),
  };
}
interface Session {
  token: string;
  sid: string;
  csrf: string;
}
const doOp = async (store: string, op: string, args: unknown) => {
  const r = await e.STORE_DO.get(e.STORE_DO.idFromName(store)).authOp(
    store,
    op,
    JSON.stringify(args)
  );
  expect(r.ok, `${op}: ${JSON.stringify(r)}`).toBe(true);
  return JSON.parse(r.json);
};
const sha = async (t: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

let n = 0;
/** A verified shopper of `store`, with this stored number (none when undefined). */
async function shopper(store: string, phone?: string) {
  const id = `phone-shopper-${++n}`;
  const email = `${id}@exit-test.invalid`;
  const link = `${store}~${await sha(id)}`;
  await doOp(store, 'register', {
    id,
    email,
    passwordHash: TEST_PASSWORD_HASH,
    firstName: 'Sho',
    lastName: 'Pper',
    verification: {
      tokenHash: await sha(link),
      expiresAt: Date.now() + 3_600_000,
      rowId: `v-${id}`,
    },
  });
  expect((await send('POST', '/auth/verify-email', { token: link })).status).toBe(200);
  if (phone !== undefined) await doOp(store, 'updateProfile', { userId: id, phone });
  const signIn = async (): Promise<Session> => {
    const sid = `sess-${id}-${++n}`;
    const r = await send('POST', '/auth/login', { email, password: PW, storeId: store }, {
      token: '',
      sid,
      csrf: '',
    } as Session);
    expect(r.status, JSON.stringify(r)).toBe(200);
    // A browser Origin: the session is the HttpOnly `token` cookie, never the body (sessionAnswerData). Take it from Set-Cookie.
    expect(r.data).not.toHaveProperty('accessToken');
    const cookie = r.setCookie.find(c => c.startsWith('token='));
    expect(cookie, 'the login set the token cookie').toBeTruthy();
    return {
      token: cookie!.slice('token='.length).split(';')[0]!,
      sid,
      csrf: r.data.csrfToken ?? '',
    };
  };
  const stored = async () => (await doOp(store, 'getProfile', { userId: id })).phone as string;
  return { id, signIn, stored };
}

describe.skipIf(e.E2E_DB === '1')(
  'shopper phone number: confirm before a stored one changes',
  () => {
    beforeAll(async () => {
      await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
      for (const [id, slug, domain] of [
        [A, 'phone-a', new URL(OWN_HOST).hostname],
        [B, 'phone-b', null],
      ]) {
        await e.PLATFORM_DB.prepare(
          "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, storage_backend, domain, domain_status) VALUES (?1, ?2, ?2, ?3, ?4, ?5, 'active')"
        )
          .bind(id, slug, 'owner-1', 'do', domain)
          .run();
        await e.PLATFORM_DB.prepare(
          `INSERT OR REPLACE INTO system_settings (id, key, value, category, is_public) VALUES (?1, ?2, '{"on":true}', 'cutover', 0)`
        )
          .bind(`m-${id}`, `customer_auth_cutover.${id}`)
          .run();
      }
    });

    it.each([
      ['change', OTHER],
      ['clear', ''],
    ])(
      '%s: refused and nothing written until the password is confirmed',
      async (_n, phone) => {
        const u = await shopper(A, FIRST);
        const s = await u.signIn();
        const edit = { firstName: 'Nour', phone };
        expect(await send('PUT', '/auth/me', edit, s)).toMatchObject({
          status: 403,
          code: 'STEP_UP_REQUIRED',
        });
        expect(await u.stored()).toBe(FIRST);

        const wrong = await send('POST', '/auth/passkeys/step-up', { password: 'wrong-1A!xyz' }, s);
        expect(wrong).toMatchObject({ status: 401, code: 'STEP_UP_FAILED' });
        expect((await send('PUT', '/auth/me', edit, s)).code).toBe('STEP_UP_REQUIRED');

        expect((await send('POST', '/auth/passkeys/step-up', { password: PW }, s)).status).toBe(
          200
        );
        // the proof belongs to this session only
        expect((await send('PUT', '/auth/me', edit, await u.signIn())).code).toBe(
          'STEP_UP_REQUIRED'
        );
        expect((await send('PUT', '/auth/me', edit, s)).status).toBe(200);
        expect((await u.stored()) ?? '').toBe(phone);
      },
      60_000
    );

    it('name edits and adding a first number stay free', async () => {
      const withNumber = await shopper(A, FIRST);
      const s = await withNumber.signIn();
      for (const body of [
        { firstName: 'Nour' },
        { firstName: 'Nour', phone: FIRST },
        { firstName: 'Nour', phone: '0100 123 4567' }, // the same number, typed the local way
      ])
        expect((await send('PUT', '/auth/me', body, s)).status, JSON.stringify(body)).toBe(200);

      const without = await shopper(A);
      const s2 = await without.signIn();
      expect((await send('PUT', '/auth/me', { phone: '' }, s2)).status).toBe(200);
      expect((await send('PUT', '/auth/me', { phone: OTHER }, s2)).status).toBe(200);
      expect(await without.stored()).toBe(OTHER);
      // from now on it is a stored number
      expect((await send('PUT', '/auth/me', { phone: FIRST }, s2)).code).toBe('STEP_UP_REQUIRED');
    }, 60_000);

    it('can be confirmed on the own domain too, and never from another store', async () => {
      const u = await shopper(A, FIRST);
      const s = await u.signIn();
      const confirm = (origin: string) =>
        send('POST', '/auth/passkeys/step-up', { password: PW }, s, origin);
      expect(await confirm('https://phone-b.ebda.app')).toMatchObject({
        status: 401,
        code: 'TOKEN_INVALID',
      });
      expect((await send('PUT', '/auth/me', { phone: OTHER }, s)).code).toBe('STEP_UP_REQUIRED');
      expect((await confirm(OWN_HOST)).status).toBe(200);
      expect((await send('PUT', '/auth/me', { phone: OTHER }, s, OWN_HOST)).status).toBe(200);
    }, 60_000);
  }
);
