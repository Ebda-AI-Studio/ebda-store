/**
 * The seven credential-management endpoints that took the password in the body (MFA enrol / bootstrap code / disable / recovery
 * codes, phone change, passkey add / remove) accept EITHER that password OR a passkey-verified session younger than 5 minutes
 * (created by the passkey step-up or a passkey sign-in: sessions.amr has hwk). Every other factor of an endpoint is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call, emailCodeFor, login, seedUser } from './helpers';
import { SoftAuthenticator } from './authenticator';
import { totpAt } from '../src/totp';

const ADMIN = 'https://store.ebda.app';
const hdr = () => ({
  origin: ADMIN,
  'cf-connecting-ip': `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
});

/** A user with one enrolled passkey, a password session, and a passkey-verified session minted by the step-up. */
async function setup() {
  const u = await seedUser();
  const s = await login(u);
  const auth = await SoftAuthenticator.create();
  const o = (
    (await (
      await call('/passkey/register/options', {
        json: { password: u.password },
        bearer: s.body.access_token,
        headers: hdr(),
      })
    ).json()) as { data: { challenge: string; rp: { id: string } } }
  ).data;
  const reg = await auth.register({ challenge: o.challenge, rpId: o.rp.id }, ADMIN);
  const done = await call('/passkey/register/verify', {
    json: { response: reg, name: 'Laptop', emailCode: await emailCodeFor(u, s.body.access_token) },
    bearer: s.body.access_token,
    headers: hdr(),
  });
  expect(done.status).toBe(201);
  const so = (
    (await (
      await call('/passkey/step-up/options', {
        method: 'POST',
        bearer: s.body.access_token,
        headers: hdr(),
      })
    ).json()) as { data: { challenge: string; rpId: string } }
  ).data;
  const v = await call('/passkey/step-up/verify', {
    json: { response: await auth.assert(so, ADMIN, u.id) },
    bearer: s.body.access_token,
    headers: hdr(),
  });
  expect(v.status).toBe(200);
  const hwk = ((await v.json()) as { data: { access_token: string } }).data.access_token;
  const list = (await (await call('/passkeys', { bearer: hwk })).json()) as {
    data: { passkeys: Array<{ id: string }> };
  };
  return { u, pwd: s.body.access_token, hwk, passkeyId: list.data.passkeys[0].id };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const ENDPOINTS: Array<{
  name: string;
  path: (c: Ctx) => string;
  body: Record<string, unknown>;
  prep?: (c: Ctx) => Promise<void>;
  /** Adding a factor to an account that HAS one already needs a second-factor session (existing enrolment policy), whatever the password: prove the password path on a factor-less account. */
  pwdOnFactorless?: boolean;
}> = [
  {
    name: 'passkey add (register options)',
    path: () => '/passkey/register/options',
    body: {},
    pwdOnFactorless: true,
  },
  {
    name: 'passkey remove',
    path: c => `/passkeys/${c.passkeyId}/delete`,
    body: {},
    // the password removes a passkey only where an authenticator app remains as the second factor (PASSKEY-2ND-1222)
    prep: async c => {
      await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'v1.x.y' WHERE id = ?1`)
        .bind(c.u.id)
        .run();
    },
  },
  { name: 'MFA enrol', path: () => '/mfa/enroll', body: {}, pwdOnFactorless: true },
  { name: 'MFA bootstrap code', path: () => '/mfa/bootstrap/code', body: {} },
  { name: 'phone change', path: () => '/phone', body: { phone: '+201000000001' } },
  {
    name: 'MFA disable',
    path: () => '/mfa/disable',
    body: { code: '000000' },
    prep: async c => {
      await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'v1.x.y' WHERE id = ?1`)
        .bind(c.u.id)
        .run();
    },
  },
  {
    name: 'recovery codes regenerate',
    path: () => '/mfa/recovery-codes/regenerate',
    body: { code: '000000' },
    prep: async c => {
      await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'v1.x.y' WHERE id = ?1`)
        .bind(c.u.id)
        .run();
    },
  },
];

/** The step-up gate's own answer: 403 STEP_UP_REQUIRED. Anything else means the gate let the request through to the endpoint. */
async function gate(c: Ctx, e: (typeof ENDPOINTS)[number], bearer: string, extra = {}) {
  const res = await call(e.path(c), {
    json: { ...e.body, ...extra },
    bearer,
    headers: hdr(),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
  return { status: res.status, code: body.error?.code };
}
const refused = (r: { status: number; code?: string }) =>
  r.status === 403 && r.code === 'STEP_UP_REQUIRED';

describe('passkey removal on an account that also has an authenticator app', () => {
  /** The setup above plus a really enrolled authenticator app. */
  async function withApp() {
    const c = await setup();
    const enrol = await call('/mfa/enroll', { json: {}, bearer: c.hwk, headers: hdr() });
    expect(enrol.status, await enrol.clone().text()).toBe(200);
    const { secret } = ((await enrol.json()) as { data: { secret: string } }).data;
    const done = await call('/mfa/enroll/verify', {
      json: { code: await totpAt(secret) },
      bearer: c.hwk,
      headers: hdr(),
    });
    expect(done.status, await done.clone().text()).toBe(200);
    // let the next code use the current time step
    await env.DB.prepare(`UPDATE users SET mfa_last_step = mfa_last_step - 5 WHERE id = ?1`)
      .bind(c.u.id)
      .run();
    return { ...c, secret };
  }
  const remove = async (c: Ctx, bearer: string, json: Record<string, unknown>) => {
    const res = await call(`/passkeys/${c.passkeyId}/delete`, { json, bearer, headers: hdr() });
    return [res.status, ((await res.json()) as { error?: { code?: string } }).error?.code];
  };

  it('a fresh passkey session needs a right code and no password', async () => {
    const c = await withApp();
    expect(await remove(c, c.hwk, {})).toEqual([403, 'MFA_REQUIRED']);
    expect(await remove(c, c.hwk, { code: 'abcdef' })).toEqual([403, 'MFA_REQUIRED']);
    expect(await remove(c, c.hwk, { code: await totpAt(c.secret) })).toEqual([200, undefined]);
  }, 60_000);

  it('a password session still needs the password AND the code', async () => {
    const c = await withApp();
    expect(await remove(c, c.pwd, { code: await totpAt(c.secret) })).toEqual([
      403,
      'STEP_UP_REQUIRED',
    ]);
    expect(await remove(c, c.pwd, { password: c.u.password })).toEqual([403, 'MFA_REQUIRED']);
    expect(
      await remove(c, c.pwd, { password: c.u.password, code: await totpAt(c.secret) })
    ).toEqual([200, undefined]);
  }, 60_000);
});

describe.each(ENDPOINTS)('passkey step-up: $name', e => {
  it('a fresh passkey-verified session with NO password passes the gate', async () => {
    const c = await setup();
    await e.prep?.(c);
    expect(refused(await gate(c, e, c.hwk))).toBe(false);
  }, 60_000);

  it('a passkey-verified session older than 5 minutes is refused', async () => {
    const c = await setup();
    await e.prep?.(c);
    await env.DB.prepare(
      `UPDATE sessions SET created_at = ?2 WHERE user_id = ?1 AND amr LIKE '%hwk%'`
    )
      .bind(c.u.id, Date.now() - 6 * 60_000)
      .run();
    expect(refused(await gate(c, e, c.hwk))).toBe(true);
  }, 60_000);

  it('the password still works on a password session', async () => {
    if (e.pwdOnFactorless) {
      const u = await seedUser();
      const s = await login(u);
      const res = await call(e.path({} as Ctx), {
        json: { ...e.body, password: u.password },
        bearer: s.body.access_token,
        headers: hdr(),
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return;
    }
    const c = await setup();
    await e.prep?.(c);
    expect(refused(await gate(c, e, c.pwd, { password: c.u.password }))).toBe(false);
  }, 60_000);

  it('a fresh password-only session with no password is refused (it is not a passkey proof)', async () => {
    const c = await setup();
    await e.prep?.(c);
    expect(refused(await gate(c, e, c.pwd))).toBe(true);
  }, 60_000);

  it('a WRONG password is refused even on a fresh passkey session (a sent password is never bypassed)', async () => {
    const c = await setup();
    await e.prep?.(c);
    expect(refused(await gate(c, e, c.hwk, { password: 'not-the-password' }))).toBe(true);
  }, 60_000);
});
