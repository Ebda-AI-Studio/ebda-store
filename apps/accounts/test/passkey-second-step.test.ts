/**
 * PASSKEY-2ND-1222: an account with a passkey is not signed in by its password alone, and its passkey is not removed by the
 * password alone. Accounts with an authenticator app behave as before.
 */
import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call, cookieOf, emailCodeFor, fakes, login, seedUser } from './helpers';
import { SoftAuthenticator } from './authenticator';

const ADMIN = 'https://store.ebda.app';
const hdr = () => ({
  origin: ADMIN,
  'cf-connecting-ip': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
});

/** A merchant or staff member who enrolled a passkey; `old` is the password session from before. */
async function withPasskey(role: 'store_admin' | 'staff') {
  const u = await seedUser({ role });
  const old = await login(u);
  const auth = await SoftAuthenticator.create();
  const o = (
    (await (
      await call('/passkey/register/options', {
        json: { password: u.password },
        bearer: old.body.access_token,
        headers: hdr(),
      })
    ).json()) as { data: { challenge: string; rp: { id: string } } }
  ).data;
  const done = await call('/passkey/register/verify', {
    json: {
      response: await auth.register({ challenge: o.challenge, rpId: o.rp.id }, ADMIN),
      name: 'Phone',
      emailCode: await emailCodeFor(u, old.body.access_token),
    },
    bearer: old.body.access_token,
    headers: hdr(),
  });
  expect(done.status).toBe(201);
  const id = (await env.DB.prepare(`SELECT id FROM passkey_credentials WHERE user_id = ?1`)
    .bind(u.id)
    .first<{ id: string }>())!.id;
  return { u, auth, old, id };
}

const passwordLogin = (u: { email: string; password: string }) =>
  call('/login', { json: { email: u.email, password: u.password } });

async function passkeyToken(auth: SoftAuthenticator, userId: string): Promise<string> {
  const o = (
    (await (await call('/passkey/login/options', { method: 'POST', headers: hdr() })).json()) as {
      data: { challenge: string; rpId: string };
    }
  ).data;
  const res = await call('/passkey/login/verify', {
    json: { response: await auth.assert(o, ADMIN, userId) },
    headers: hdr(),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { access_token: string } }).data.access_token;
}

const count = async (userId: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM passkey_credentials WHERE user_id = ?1`)
    .bind(userId)
    .first<{ n: number }>())!.n;

describe.each(['store_admin', 'staff'] as const)('a passkey is a second step (%s)', role => {
  it('the right password alone makes no session: no cookie, no token, no new session row', async () => {
    const { u } = await withPasskey(role);
    const sessions = () =>
      env.DB.prepare(`SELECT count(*) AS n FROM sessions WHERE user_id = ?1`).bind(u.id).first();
    const before = await sessions();
    const res = await passwordLogin(u);
    expect(res.status).toBe(200);
    expect(cookieOf(res)).toBe('');
    // the challenge is only for the lost-device reset; the next test proves that it signs nobody in
    expect(((await res.json()) as { data: object }).data).toEqual({
      secondFactorRequired: true,
      challenge: expect.any(String),
    });
    expect(await sessions()).toEqual(before);
  });

  it('the challenge of that answer signs nobody in, and opens the slow reset of a lost passkey', async () => {
    const { u } = await withPasskey(role);
    // a password old enough to start (MFA-RESET-RULE-1222)
    await env.DB.prepare(`UPDATE users SET updated_at = ?2 WHERE id = ?1`)
      .bind(u.id, new Date(Date.now() - 30 * 24 * 3_600_000).toISOString())
      .run();
    const answer = (await (await passwordLogin(u)).json()) as { data: { challenge: string } };
    const { challenge } = answer.data;
    const mfa = await call('/login/mfa', { json: { challenge, code: '123456' } });
    expect(mfa.status).toBe(401);
    expect(cookieOf(mfa)).toBe('');
    fakes.mails.length = 0;
    expect((await call('/mfa/recovery/start', { json: { challenge } })).status).toBe(202);
    expect(fakes.mails.filter(m => m.kind === 'mfa_recovery')).toHaveLength(1);
    expect(await count(u.id)).toBe(1); // nothing is removed before the mailbox code and the 24 hours
  });

  it('the passkey itself signs in', async () => {
    const { u, auth } = await withPasskey(role);
    expect(await passkeyToken(auth, u.id)).toBeTruthy();
  });

  it('the password does not remove the passkey; the passkey does', async () => {
    const { u, auth, old, id } = await withPasskey(role);
    const res = await call(`/passkeys/${id}/delete`, {
      json: { password: u.password },
      bearer: old.body.access_token,
      headers: hdr(),
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('STEP_UP_REQUIRED');
    expect(await count(u.id)).toBe(1);
    const removed = await call(`/passkeys/${id}/delete`, {
      json: {},
      bearer: await passkeyToken(auth, u.id),
      headers: hdr(),
    });
    expect(removed.status).toBe(200);
    expect(await count(u.id)).toBe(0);
  });

  it('a password reset does not open the way for the password alone', async () => {
    const { u } = await withPasskey(role);
    await call('/password/forgot', { json: { email: u.email } });
    const next = { email: u.email, password: 'N3w!Passw0rdXY' };
    const r = await call('/password/reset', {
      json: { email: u.email, code: fakes.mails.at(-1)!.code, newPassword: next.password },
    });
    expect(r.status).toBe(200);
    expect(cookieOf(r)).toBe('');
    // Holds while a reset keeps passkeys. #1676 removes them on reset; whoever merges second changes this line.
    expect(cookieOf(await passwordLogin(next))).toBe('');
  });
});

describe('unchanged', () => {
  it('no passkey and no authenticator app: the password signs in', async () => {
    const u = await seedUser({ role: 'staff' });
    expect(cookieOf(await passwordLogin(u))).not.toBe('');
  });

  it('with an authenticator app the password is answered with the code step, passkey or not', async () => {
    const { u } = await withPasskey('store_admin');
    await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'v1.x.y' WHERE id = ?1`)
      .bind(u.id)
      .run();
    const body = (await (await passwordLogin(u)).json()) as { data: { mfaRequired?: boolean } };
    expect(body.data.mfaRequired).toBe(true);
  });
});
