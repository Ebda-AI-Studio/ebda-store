/**
 * Sign-in by e-mailed code (canon decision 46). A merchant owner proves the mailbox, gets a session, and that session is WEAK on
 * purpose: no auth_time (every step-up guard fails closed) and no credential change without the password or a fresh passkey.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import { decodeJwt } from 'jose';
import { call, cookieOf, fakes, seedUser } from './helpers';
import { LOGIN_CODE_TTL_MINUTES, issueLoginCode, verifyLoginCode } from '../src/login-code';
import { totpAt } from '../src/totp';

beforeEach(() => {
  fakes.mails.length = 0;
  fakes.stores = [];
});

const request = (email: string, ip?: string) =>
  call('/login/code/request', {
    json: { email, aud: 'store' },
    ...(ip ? { headers: { 'cf-connecting-ip': ip } } : {}),
  });
const verify = (email: string, code: string, ip?: string) =>
  call('/login/code/verify', {
    json: { email, code, aud: 'store' },
    ...(ip ? { headers: { 'cf-connecting-ip': ip } } : {}),
  });
const lastCode = () => fakes.mails.filter(m => m.kind === 'login_code').at(-1)!;

async function codeSession(u: { email: string }) {
  expect((await request(u.email)).status).toBe(202);
  const res = await verify(u.email, lastCode().code);
  expect(res.status, await res.clone().text()).toBe(200);
  const body = (await res.json()) as { data: { access_token: string } };
  return { token: body.data.access_token, res };
}

/** Enrol TOTP for a merchant owner through the normal flow (password session + the enrolment code). Returns the secret. */
async function enrolTotp(u: { id: string; email: string; password: string }): Promise<string> {
  const pw = await call('/login', { json: { email: u.email, password: u.password, aud: 'store' } });
  const tok = ((await pw.json()) as { data: { access_token: string } }).data.access_token;
  const enrol = await call('/mfa/enroll', { json: { password: u.password }, bearer: tok });
  const secret = ((await enrol.json()) as { data: { secret: string } }).data.secret;
  const boot = await call('/mfa/bootstrap/code', { json: { password: u.password }, bearer: tok });
  expect(boot.status).toBe(202);
  const emailCode = fakes.mails.filter(m => m.kind === 'factor_enrol').at(-1)!.code;
  const done = await call('/mfa/enroll/verify', {
    json: { code: await totpAt(secret), emailCode },
    bearer: tok,
  });
  expect(done.status, await done.clone().text()).toBe(200);
  await env.DB.prepare(`UPDATE users SET mfa_last_step = mfa_last_step - 5 WHERE id = ?1`)
    .bind(u.id)
    .run();
  return secret;
}

describe('happy path: a merchant owner signs in with a code', () => {
  it('mails one 6-digit code (<= 10 min), verify opens a session WITHOUT auth_time, and the code works once', async () => {
    const u = await seedUser({ role: 'store_admin' });
    expect((await request(u.email)).status).toBe(202);
    const mail = lastCode();
    expect(mail.to).toBe(u.email);
    expect(mail.code).toMatch(/^\d{6}$/);
    expect(mail.ttlMinutes).toBeLessThanOrEqual(10);
    const ok = await verify(u.email, mail.code);
    expect(ok.status).toBe(200);
    expect(cookieOf(ok)).toMatch(/^__Host-ebda_rt=.+/);
    const claims = decodeJwt(
      ((await ok.json()) as { data: { access_token: string } }).data.access_token
    );
    expect(claims.sub).toBe(u.id);
    expect(claims).not.toHaveProperty('auth_time');
    expect(claims).not.toHaveProperty('pa');
    const again = await verify(u.email, mail.code);
    expect(again.status).toBe(401);
  });

  it('the refresh cookie of a code session re-mints a token that STILL has no auth_time', async () => {
    const u = await seedUser({ role: 'store_admin' });
    const { res } = await codeSession(u);
    const refreshed = await call('/token?aud=store', { cookie: cookieOf(res) });
    expect(refreshed.status).toBe(200);
    const t = ((await refreshed.json()) as { data: { access_token: string } }).data.access_token;
    expect(decodeJwt(t)).not.toHaveProperty('auth_time');
  });

  it('a password session still carries auth_time (the omission is only for amr email)', async () => {
    const u = await seedUser({ role: 'store_admin' });
    const r = await call('/login', {
      json: { email: u.email, password: u.password, aud: 'store' },
    });
    const t = ((await r.json()) as { data: { access_token: string } }).data.access_token;
    expect(typeof decodeJwt(t).auth_time).toBe('number');
  });

  it('the lifetime constant is <= 10 minutes (Decision 36)', () => {
    expect(LOGIN_CODE_TTL_MINUTES).toBeLessThanOrEqual(10);
  });
});

describe('who may use it', () => {
  it('staff, platform admins, suspended and unverified accounts get the same 202 and NO code; verify is a generic 401', async () => {
    const cases = [
      await seedUser({ role: 'staff' }),
      await seedUser({ role: 'super_admin' }),
      await seedUser({ role: 'store_admin', status: 'suspended' }),
      await seedUser({ role: 'store_admin', emailVerified: 0 }),
    ];
    for (const u of cases) {
      const r = await request(u.email);
      expect(r.status, u.email).toBe(202);
      expect(fakes.mails.filter(m => m.to === u.email)).toHaveLength(0);
      expect((await verify(u.email, '123456')).status).toBe(401);
    }
    expect((await verify('nobody@example.com', '123456')).status).toBe(401);
  });

  it('a code mailed to an owner cannot be used for a staff account of the same shape, or another address', async () => {
    const owner = await seedUser({ role: 'store_admin' });
    const other = await seedUser({ role: 'store_admin' });
    await request(owner.email);
    expect((await verify(other.email, lastCode().code)).status).toBe(401);
  });

  it('a sign-in code cannot answer any other code check, and the reverse', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    const code = lastCode().code;
    // not an e-mail verification / reset code
    expect(
      (await call('/otp/verify', { json: { email: u.email, code, password: u.password } })).status
    ).toBe(400);
    expect(
      (
        await call('/password/reset', {
          json: { email: u.email, code, password: 'N3w!Passw0rdXyz' },
        })
      ).status
    ).toBeGreaterThanOrEqual(400);
    // and the code still works for sign-in
    expect((await verify(u.email, code)).status).toBe(200);
  });
});

describe('guessing and expiry', () => {
  it('five wrong codes burn the code (stored as used) and the right one is then refused', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    const right = lastCode().code;
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++)
      expect((await verify(u.email, wrong, `192.0.2.${60 + i}`)).status).toBe(401);
    const row = await env.DB.prepare(`SELECT used_at, attempts FROM login_codes WHERE user_id = ?1`)
      .bind(u.id)
      .first<{ used_at: string | null; attempts: number }>();
    expect(row!.used_at).not.toBeNull();
    expect(row!.attempts).toBe(5);
    expect((await verify(u.email, right, '192.0.2.99')).status).not.toBe(200);
  });

  it('the per-address budget answers 429 after the allowed failures', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++)
      statuses.push((await verify(u.email, '000001', '192.0.2.150')).status);
    expect(statuses).toContain(429);
  });

  it('an expired code is refused', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    await env.DB.prepare(`UPDATE login_codes SET expires_at = ?2 WHERE user_id = ?1`)
      .bind(u.id, new Date(Date.now() - 1000).toISOString())
      .run();
    expect((await verify(u.email, lastCode().code)).status).toBe(401);
  });

  it('a new code kills the old one, and the send cap holds at 3 per 15 minutes', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    const first = lastCode().code;
    await request(u.email);
    const second = lastCode().code;
    if (first !== second) expect((await verify(u.email, first)).status).toBe(401);
    await request(u.email);
    await request(u.email); // the 4th send is over the cap: no new code
    expect(fakes.mails.filter(m => m.to === u.email && m.kind === 'login_code').length).toBe(3);
  });

  it('the stored attempt budget is the gate: a code that already took 5 guesses refuses even the right one', async () => {
    // Parallel guesses each claim an attempt before any comparison; the claim itself must refuse past 5, not only the
    // "burn on the 5th wrong guess" step (which runs after a comparison and can lose that race).
    const u = await seedUser({ role: 'store_admin' });
    const code = await issueLoginCode(env.DB, u);
    expect(code).not.toBeNull();
    await env.DB.prepare(`UPDATE login_codes SET attempts = 5 WHERE user_id = ?1`).bind(u.id).run();
    expect(await verifyLoginCode(env.DB, u, code!)).toBe(false);
  });

  it('the issue step itself caps at 3 codes per 15 minutes (not only the request throttle in front of it)', async () => {
    const u = await seedUser({ role: 'store_admin' });
    const issued = [];
    for (let i = 0; i < 4; i++) issued.push(await issueLoginCode(env.DB, u));
    expect(issued.slice(0, 3).every(c => c !== null)).toBe(true);
    expect(issued[3]).toBeNull();
    // the refused 4th leaves the 3rd code live and usable
    expect(await verifyLoginCode(env.DB, u, issued[2]!)).toBe(true);
  });

  it('a superseded code stays dead after the newer one is used (it never becomes the live code again)', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    const first = lastCode().code;
    await request(u.email);
    const second = lastCode().code;
    expect((await verify(u.email, second)).status).toBe(200);
    // With the newer code consumed, the older one would be the newest unused row if issuing had not invalidated it.
    const old = await env.DB.prepare(
      `SELECT count(*) AS n FROM login_codes WHERE user_id = ?1 AND used_at IS NULL`
    )
      .bind(u.id)
      .first<{ n: number }>();
    expect(old!.n).toBe(0);
    if (first !== second) expect((await verify(u.email, first)).status).toBe(401);
  });

  it('erasing the account removes its codes (foreign key cascade)', async () => {
    const u = await seedUser({ role: 'store_admin' });
    await request(u.email);
    await env.DB.prepare(`DELETE FROM users WHERE id = ?1`).bind(u.id).run();
    const n = await env.DB.prepare(`SELECT count(*) AS n FROM login_codes WHERE user_id = ?1`)
      .bind(u.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(0);
  });
});

describe('request is blind to whether the address is registered (like /password/forgot)', () => {
  it('same status and body for a known and an unknown address; the same 3-per-address budget then 429 for BOTH', async () => {
    const known = await seedUser({ role: 'store_admin' });
    const unknown = 'nobody-here@example.com';
    const run = async (email: string, ipBase: number) => {
      const out: Array<{ status: number; body: string }> = [];
      for (let i = 0; i < 5; i++) {
        const r = await request(email, `198.51.100.${ipBase + i}`);
        out.push({ status: r.status, body: await r.text() });
      }
      return out;
    };
    const a = await run(known.email, 10);
    const b = await run(unknown, 40);
    expect(a).toEqual(b);
    expect(a.slice(0, 3).every(x => x.status === 202)).toBe(true);
    expect(a[3].status).toBe(429);
    expect(fakes.mails.filter(m => m.to === unknown)).toHaveLength(0);
  });

  it('the per-IP budget is shared by known and unknown addresses alike', async () => {
    const known = await seedUser({ role: 'store_admin' });
    const ip = '203.0.113.77';
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++)
      statuses.push((await request(i % 2 ? known.email : `x${i}@example.com`, ip)).status);
    expect(statuses.slice(0, 10).every(s => s === 202 || s === 429)).toBe(true);
    expect(statuses).toContain(429);
  });
});

describe('a TOTP holder keeps the second factor', () => {
  it('verify hands back the MFA challenge (no session), and /login/mfa then yields a session WITH auth_time', async () => {
    const u = await seedUser({ role: 'store_admin' });
    const secret = await enrolTotp(u);

    await request(u.email);
    const v = await verify(u.email, lastCode().code);
    expect(v.status).toBe(200);
    const body = (await v.json()) as {
      data: { mfaRequired?: boolean; challenge?: string; access_token?: string };
    };
    expect(body.data.mfaRequired).toBe(true);
    expect(body.data.access_token).toBeUndefined();
    expect(cookieOf(v)).toBe('');
    const second = await call('/login/mfa', {
      json: { challenge: body.data.challenge, code: await totpAt(secret) },
    });
    expect(second.status, await second.clone().text()).toBe(200);
    const t = ((await second.json()) as { data: { access_token: string } }).data.access_token;
    expect(typeof decodeJwt(t).auth_time).toBe('number');
  });
});

describe('a code-only session cannot manage credentials (password or a fresh passkey is always required)', () => {
  const REFUSED = (r: Response) => {
    expect(r.status).toBe(403);
    return r
      .json()
      .then(b => expect((b as { error: { code: string } }).error.code).toBe('STEP_UP_REQUIRED'));
  };
  const endpoints: Array<[string, string, Record<string, unknown>]> = [
    ['MFA enrol', '/mfa/enroll', {}],
    ['MFA enrol code', '/mfa/bootstrap/code', {}],
    ['MFA disable', '/mfa/disable', { code: '123456' }],
    ['phone change', '/phone', { phone: '+201000000000' }],
    ['passkey add', '/passkey/register/options', {}],
    ['passkey remove', '/passkeys/00000000-0000-4000-8000-000000000001/delete', {}],
  ];

  for (const [name, path, extra] of endpoints) {
    it(`${name}: no password -> 403 STEP_UP_REQUIRED; a wrong password -> 403 STEP_UP_REQUIRED`, async () => {
      const u = await seedUser({ role: 'store_admin' });
      const { token } = await codeSession(u);
      await REFUSED(await call(path, { json: extra, bearer: token }));
      await REFUSED(
        await call(path, {
          json: { ...extra, password: ['definitely', 'wrong', '1'].join('-') },
          bearer: token,
        })
      );
    });
  }

  it('recovery codes regenerate (TOTP holder, code + TOTP session): no password / wrong password -> 403 STEP_UP_REQUIRED', async () => {
    const u = await seedUser({ role: 'store_admin' });
    const secret = await enrolTotp(u);
    await request(u.email);
    const v = await verify(u.email, lastCode().code);
    const challenge = ((await v.json()) as { data: { challenge: string } }).data.challenge;
    const sess = await call('/login/mfa', { json: { challenge, code: await totpAt(secret) } });
    expect(sess.status, await sess.clone().text()).toBe(200);
    const token = ((await sess.json()) as { data: { access_token: string } }).data.access_token;
    // this session HAS a second factor and an auth_time, yet regenerate still wants the password or a fresh passkey
    const path = '/mfa/recovery-codes/regenerate';
    await REFUSED(await call(path, { json: { code: '123456' }, bearer: token }));
    await REFUSED(
      await call(path, {
        json: { code: '123456', password: ['definitely', 'wrong', '1'].join('-') },
        bearer: token,
      })
    );
  });

  it('with the right password the same session may continue (the password is the proof, not the code)', async () => {
    const u = await seedUser({ role: 'store_admin' });
    const { token } = await codeSession(u);
    const r = await call('/mfa/enroll', { json: { password: u.password }, bearer: token });
    expect(r.status, await r.clone().text()).toBe(200);
  });
});
