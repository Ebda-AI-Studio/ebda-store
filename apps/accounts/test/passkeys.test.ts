import { describe, it, expect } from 'vitest';
import { env } from 'cloudflare:test';
import { call, emailCodeFor, cookieOf, login, seedUser } from './helpers';
import { SoftAuthenticator } from './authenticator';

const ADMIN = 'https://store.ebda.app';
const RP = 'store.ebda.app';
// a fresh client IP per call: the per-IP failure throttle is exercised in identity.test.ts, not here
const hdr = (origin = ADMIN) => ({
  origin,
  'cf-connecting-ip': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
});

async function enroll(u: { email: string; password: string }, origin = ADMIN) {
  const s = await login(u);
  const auth = await SoftAuthenticator.create();
  const opts = (await (
    await call('/passkey/register/options', {
      json: { password: u.password },
      bearer: s.body.access_token,
      headers: hdr(origin),
    })
  ).json()) as {
    data: {
      challenge: string;
      rp: { id: string };
      authenticatorSelection: { userVerification: string; residentKey: string };
    };
  };
  expect(opts.data.rp.id).toBe(new URL(origin).hostname);
  expect(opts.data.authenticatorSelection).toMatchObject({
    userVerification: 'required',
    residentKey: 'required',
  });
  const reg = await auth.register(
    { challenge: opts.data.challenge, rpId: opts.data.rp.id },
    origin
  );
  const done = await call('/passkey/register/verify', {
    json: { response: reg, name: 'Laptop', emailCode: await emailCodeFor(u, s.body.access_token) },
    bearer: s.body.access_token,
    headers: hdr(origin),
  });
  return { s, auth, done };
}

async function passkeyLogin(
  auth: SoftAuthenticator,
  userId: string,
  origin = ADMIN,
  opts: { counter?: number; handle?: string | null } = {}
) {
  const o = (await (
    await call('/passkey/login/options', { method: 'POST', headers: hdr(origin) })
  ).json()) as { data: { challenge: string; rpId: string } };
  const assertion = await auth.assert(
    { challenge: o.data.challenge, rpId: o.data.rpId },
    origin,
    opts.handle === null ? undefined : (opts.handle ?? userId),
    opts.counter
  );
  return call('/passkey/login/verify', { json: { response: assertion }, headers: hdr(origin) });
}

describe('passkeys', () => {
  it('register (with password step-up) then sign in with no email; the session is a full one and satisfies MFA', async () => {
    const u = await seedUser();
    const { done, auth } = await enroll(u);
    expect(done.status).toBe(201);
    const row = await env.DB.prepare(`SELECT * FROM passkey_credentials WHERE user_id = ?1`)
      .bind(u.id)
      .first<{ rp_id: string; public_key: string; counter: number; credential_id: string }>();
    expect(row!.rp_id).toBe(RP);
    expect(row!.credential_id).toBe(auth.id);
    expect(row!.public_key).toMatch(/^[A-Za-z0-9_-]+$/); // base64url COSE, the Store's encoding
    const res = await passkeyLogin(auth, u.id);
    expect(res.status).toBe(200);
    expect(cookieOf(res)).not.toBe('');
    const body = (await res.json()) as { data: { user: { id: string }; access_token: string } };
    expect(body.data.user.id).toBe(u.id);
    const after = await env.DB.prepare(
      `SELECT counter, last_used_at FROM passkey_credentials WHERE user_id = ?1`
    )
      .bind(u.id)
      .first<{ counter: number; last_used_at: string }>();
    expect(after!.counter).toBe(1);
    expect(after!.last_used_at).toBeTruthy();
  });

  it('even with MFA enabled, a passkey login skips the code step', async () => {
    const u = await seedUser();
    const { auth } = await enroll(u);
    await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'v1.x.y' WHERE id = ?1`)
      .bind(u.id)
      .run();
    expect((await passkeyLogin(auth, u.id)).status).toBe(200);
  });

  it('registration needs the password again and a registered ceremony origin', async () => {
    const u = await seedUser();
    const s = await login(u);
    expect(
      (
        await call('/passkey/register/options', {
          json: { password: 'wrong' },
          bearer: s.body.access_token,
          headers: hdr(),
        })
      ).status
    ).toBe(403);
    const evil = await call('/passkey/register/options', {
      json: { password: u.password },
      bearer: s.body.access_token,
      headers: hdr('https://evil.example'),
    });
    expect(evil.status).toBe(403); // refused by the origin guard before it reaches the ceremony
    expect(
      (
        await call('/passkey/login/options', {
          method: 'POST',
          headers: hdr('https://evil.example'),
        })
      ).status
    ).toBe(403);
  });

  it('a replayed assertion fails (challenge is single use) and a regressed counter fails (cloned authenticator)', async () => {
    const u = await seedUser();
    const { auth } = await enroll(u);
    const o = (await (
      await call('/passkey/login/options', { method: 'POST', headers: hdr() })
    ).json()) as { data: { challenge: string; rpId: string } };
    const a = await auth.assert({ challenge: o.data.challenge, rpId: o.data.rpId }, ADMIN, u.id);
    expect(
      (await call('/passkey/login/verify', { json: { response: a }, headers: hdr() })).status
    ).toBe(200);
    expect(
      (await call('/passkey/login/verify', { json: { response: a }, headers: hdr() })).status
    ).toBe(401); // replay
    const clone = await passkeyLogin(auth, u.id, ADMIN, { counter: 1 }); // counter did not advance
    expect(clone.status).toBe(401);
  });

  it('every failure is the same answer: unknown credential, wrong origin, wrong user handle', async () => {
    const u = await seedUser();
    const { auth } = await enroll(u);
    const stranger = await SoftAuthenticator.create();
    const unknown = await passkeyLogin(stranger, u.id);
    const wrongHandle = await passkeyLogin(auth, u.id, ADMIN, { handle: crypto.randomUUID() });
    const o = (await (
      await call('/passkey/login/options', { method: 'POST', headers: hdr() })
    ).json()) as { data: { challenge: string; rpId: string } };
    const a = await auth.assert({ challenge: o.data.challenge, rpId: o.data.rpId }, ADMIN, u.id);
    const wrongOrigin = await call('/passkey/login/verify', {
      json: { response: a },
      headers: hdr('https://orders.ebda.app'),
    });
    const bodies = await Promise.all(
      [unknown, wrongHandle, wrongOrigin].map(async r => ({ s: r.status, b: await r.json() }))
    );
    for (const b of bodies) expect(b.s).toBe(401);
    expect(bodies[0].b).toEqual(bodies[1].b);
    expect(bodies[1].b).toEqual(bodies[2].b);
  });

  it('a credential registered for another origin cannot sign in from this one (rpId is bound)', async () => {
    const u = await seedUser();
    const { auth } = await enroll(u, 'https://orders.ebda.app');
    const res = await passkeyLogin(auth, u.id, ADMIN);
    expect(res.status).toBe(401);
    expect((await passkeyLogin(auth, u.id, 'https://orders.ebda.app')).status).toBe(200);
  });

  it('rename touches only your own passkey', async () => {
    const u = await seedUser();
    const other = await seedUser();
    const { s, done } = await enroll(u);
    expect(done.status).toBe(201);
    const list = (await (await call('/passkeys', { bearer: s.body.access_token })).json()) as {
      data: { passkeys: Array<{ id: string }> };
    };
    const id = list.data.passkeys[0].id;
    expect(
      (
        await call(`/passkeys/${id}/rename`, {
          json: { name: '  My   phone ' },
          bearer: s.body.access_token,
        })
      ).status
    ).toBe(200);
    const after = (await (await call('/passkeys', { bearer: s.body.access_token })).json()) as {
      data: { passkeys: Array<{ name: string }> };
    };
    expect(after.data.passkeys[0].name).toBe('My phone');
    const o = await login(other);
    expect(
      (
        await call(`/passkeys/${id}/rename`, {
          json: { name: 'stolen' },
          bearer: o.body.access_token,
        })
      ).status
    ).toBe(404);
  });

  it('a suspended account cannot sign in with a passkey; list and delete need the bearer and the password', async () => {
    const u = await seedUser();
    const { auth, s } = await enroll(u);
    const list = (await (await call('/passkeys', { bearer: s.body.access_token })).json()) as {
      data: { passkeys: Array<{ id: string }> };
    };
    expect(list.data.passkeys).toHaveLength(1);
    const id = list.data.passkeys[0].id;
    expect(
      (
        await call(`/passkeys/${id}/delete`, {
          json: { password: 'bad' },
          bearer: s.body.access_token,
        })
      ).status
    ).toBe(403);
    await env.DB.prepare(`UPDATE users SET status = 'suspended' WHERE id = ?1`).bind(u.id).run();
    expect((await passkeyLogin(auth, u.id)).status).toBe(401);
    await env.DB.prepare(`UPDATE users SET status = 'active' WHERE id = ?1`).bind(u.id).run();
    // the only second factor is removed with that factor (PASSKEY-2ND-1222), not with the password
    const signedIn = (await (await passkeyLogin(auth, u.id)).json()) as {
      data: { access_token: string };
    };
    expect(
      (
        await call(`/passkeys/${id}/delete`, {
          json: {},
          bearer: signedIn.data.access_token,
          headers: hdr(),
        })
      ).status
    ).toBe(200);
    expect((await passkeyLogin(auth, u.id)).status).toBe(401);
  });
});

/** Step-up with a passkey (Plan 2026-12-01-step-up-scope-and-passkey): a fresh, user-bound, single-use, UV-required assertion. */
describe('passkey step-up', () => {
  type Opts = { challenge: string; rpId: string; allowCredentials?: Array<{ id: string }> };
  const stepUpOptions = async (bearer: string, origin = ADMIN) => {
    const res = await call('/passkey/step-up/options', {
      method: 'POST',
      bearer,
      headers: hdr(origin),
    });
    return { res, opts: ((await res.clone().json()) as { data: Opts }).data };
  };
  const stepUpVerify = (bearer: string, response: unknown, origin = ADMIN) =>
    call('/passkey/step-up/verify', { json: { response }, bearer, headers: hdr(origin) });
  const authTimeOf = (token: string): number =>
    JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).auth_time;

  it('a user-bound challenge, answered by their own passkey with UV, mints a fresh session for that user', async () => {
    const u = await seedUser();
    const { auth, s } = await enroll(u);
    const { res, opts } = await stepUpOptions(s.body.access_token);
    expect(res.status).toBe(200);
    expect(opts.allowCredentials?.map(c => c.id)).toEqual([auth.id]);
    const row = await env.DB.prepare(
      `SELECT kind, user_id, expires_at FROM challenges WHERE id = ?1`
    )
      .bind(opts.challenge)
      .first<{ kind: string; user_id: string; expires_at: number }>();
    expect(row).toMatchObject({ kind: 'passkey-step-up', user_id: u.id });
    expect(row!.expires_at - Date.now()).toBeLessThanOrEqual(2 * 60_000);
    const done = await stepUpVerify(s.body.access_token, await auth.assert(opts, ADMIN, u.id));
    expect(done.status).toBe(200);
    const body = (await done.json()) as { data: { user: { id: string }; access_token: string } };
    expect(body.data.user.id).toBe(u.id);
    // the fresh auth_time is what the Store API's step-up guard reads
    expect(Math.abs(authTimeOf(body.data.access_token) - Date.now() / 1000)).toBeLessThan(10);
  });

  it('a replayed assertion is refused (the challenge is single-use)', async () => {
    const u = await seedUser();
    const { auth, s } = await enroll(u);
    const { opts } = await stepUpOptions(s.body.access_token);
    const assertion = await auth.assert(opts, ADMIN, u.id);
    expect((await stepUpVerify(s.body.access_token, assertion)).status).toBe(200);
    expect((await stepUpVerify(s.body.access_token, assertion)).status).toBe(401);
  });

  it('an assertion without user verification is refused', async () => {
    const u = await seedUser();
    const { auth, s } = await enroll(u);
    const { opts } = await stepUpOptions(s.body.access_token);
    auth.userVerified = false;
    expect(
      (await stepUpVerify(s.body.access_token, await auth.assert(opts, ADMIN, u.id))).status
    ).toBe(401);
  });

  it('an expired challenge is refused', async () => {
    const u = await seedUser();
    const { auth, s } = await enroll(u);
    const { opts } = await stepUpOptions(s.body.access_token);
    await env.DB.prepare(`UPDATE challenges SET expires_at = ?2 WHERE id = ?1`)
      .bind(opts.challenge, Date.now() - 1000)
      .run();
    expect(
      (await stepUpVerify(s.body.access_token, await auth.assert(opts, ADMIN, u.id))).status
    ).toBe(401);
  });

  it('a stale sign count (counter regression) is refused', async () => {
    const u = await seedUser();
    const { auth, s } = await enroll(u);
    expect((await passkeyLogin(auth, u.id, ADMIN, { counter: 5 })).status).toBe(200);
    const { opts } = await stepUpOptions(s.body.access_token);
    expect(
      (await stepUpVerify(s.body.access_token, await auth.assert(opts, ADMIN, u.id, 3))).status
    ).toBe(401);
  });

  it("another user's passkey cannot answer my challenge, and my challenge is not usable at sign-in (nor a sign-in challenge here)", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const { s: sa } = await enroll(a);
    const { auth: authB } = await enroll(b);
    const { opts } = await stepUpOptions(sa.body.access_token);
    // B's own valid passkey answers A's step-up challenge: refused (credential owner != bearer)
    expect(
      (await stepUpVerify(sa.body.access_token, await authB.assert(opts, ADMIN, b.id))).status
    ).toBe(401);
    // a step-up challenge presented to the sign-in endpoint
    const second = await stepUpOptions(sa.body.access_token);
    const asLogin = await call('/passkey/login/verify', {
      json: { response: await authB.assert(second.opts, ADMIN, b.id) },
      headers: hdr(),
    });
    expect(asLogin.status).toBe(401);
    // a sign-in challenge presented to the step-up endpoint
    const lo = (await (
      await call('/passkey/login/options', { method: 'POST', headers: hdr() })
    ).json()) as { data: { challenge: string; rpId: string } };
    expect(
      (await stepUpVerify(sa.body.access_token, await authB.assert(lo.data, ADMIN, b.id))).status
    ).toBe(401);
  });

  it('needs a signed-in user; a user with no passkey on this host gets 409; an unregistered origin is refused', async () => {
    const u = await seedUser();
    const s = await login(u);
    expect(
      (await call('/passkey/step-up/options', { method: 'POST', headers: hdr() })).status
    ).toBe(401);
    expect((await stepUpOptions(s.body.access_token)).res.status).toBe(409);
    const v = await enroll(await seedUser());
    expect((await stepUpOptions(v.s.body.access_token, 'https://evil.example')).res.status).toBe(
      403
    );
  });
});
