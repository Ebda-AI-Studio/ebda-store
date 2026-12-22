/**
 * Lost device for an account whose second step is a passkey (PASSKEY-RECOVERY-1222): the same way as a lost authenticator
 * (mailbox, a password at least 7 days old, 24 hours). One test per way back that must work.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { env } from 'cloudflare:test';
import { call, emailCodeFor, fakes, login, seedUser } from './helpers';
import { SoftAuthenticator } from './authenticator';
import { totpAt } from '../src/totp';
import { sha256Hex } from '../src/util';

const DAY = 24 * 3_600_000;

beforeEach(() => {
  fakes.mails.length = 0;
  fakes.notices.length = 0;
  fakes.stores = [];
  fakes.failingMails.clear();
  fakes.noMailer = false;
});

type LoginData = {
  secondFactorRequired?: boolean;
  mfaRequired?: boolean;
  challenge?: string;
  access_token?: string;
};

async function lostDevice(over: Parameters<typeof seedUser>[0] & { app?: boolean } = {}) {
  const { app, ...seed } = over;
  const u = await seedUser(seed);
  await env.DB.prepare(
    `INSERT INTO passkey_credentials (id, user_id, credential_id, public_key, counter, device_type, rp_id, name, created_at) VALUES (?1,?2,?1,'AAAA',0,'singleDevice','store.ebda.app','Lost phone',?3)`
  )
    .bind(`lost-${u.id}`, u.id, new Date().toISOString())
    .run();
  if (app)
    await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'v1.a.b' WHERE id = ?1`)
      .bind(u.id)
      .run();
  // a password old enough to start (MFA-RESET-RULE-1222)
  await env.DB.prepare(`UPDATE users SET updated_at = ?2 WHERE id = ?1`)
    .bind(u.id, new Date(Date.now() - 30 * DAY).toISOString())
    .run();
  return u;
}

/**
 * The live `mfa` challenge a password sign-in hands to a passkey-only account. Seeded here: the sign-in rule that hands it
 * out is its own change (PASSKEY-2ND-1222), and everything after the challenge is what this file proves.
 */
async function passkeyChallenge(userId: string) {
  const challenge = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const id = await sha256Hex(challenge);
  await env.DB.prepare(
    `INSERT INTO challenges (id, kind, user_id, data, expires_at) VALUES (?1,'mfa',?2,'{}',?3)`
  )
    .bind(id, userId, Date.now() + 300_000)
    .run();
  return challenge;
}

const signIn = async (email: string, password: string) =>
  ((await (await call('/login', { json: { email, password } })).json()) as { data: LoginData })
    .data;

const factors = (userId: string) =>
  env.DB.prepare(
    `SELECT mfa_enabled AS app, (SELECT count(*) FROM passkey_credentials p WHERE p.user_id = users.id) AS passkeys
     FROM users WHERE id = ?1`
  )
    .bind(userId)
    .first<{ app: number; passkeys: number }>();

/** start, confirm, wait out the 24 hours, finish. */
async function recover(userId: string, challenge: string) {
  const started = await call('/mfa/recovery/start', { json: { challenge } });
  expect(started.status).toBe(202);
  const { recovery } = ((await started.json()) as { data: { recovery: string } }).data;
  const code = fakes.mails.filter(m => m.kind === 'mfa_recovery').at(-1)!.code;
  expect((await call('/mfa/recovery/confirm', { json: { recovery, code } })).status).toBe(200);
  await env.DB.prepare(
    `UPDATE mfa_recovery_requests SET eligible_at = ?2, expires_at = ?3 WHERE user_id = ?1`
  )
    .bind(userId, Date.now() - 1000, Date.now() + 3_600_000)
    .run();
  expect((await call('/mfa/recovery/complete', { json: { recovery, code } })).status).toBe(200);
}

describe('lost device, password known', () => {
  it.each(['store_admin', 'staff'] as const)('passkey only, %s', async role => {
    const u = await lostDevice({ role });
    await recover(u.id, await passkeyChallenge(u.id));
    expect(await factors(u.id)).toEqual({ app: 0, passkeys: 0 });
    expect(fakes.notices).toContainEqual(
      expect.objectContaining({ to: u.email, change: 'all_passkeys_removed' })
    );
    expect(fakes.notices).not.toContainEqual(expect.objectContaining({ change: 'mfa_disabled' }));
    expect((await signIn(u.email, u.password)).access_token).toBeTruthy();
  });

  it.each(['store_admin', 'staff'] as const)(
    'authenticator app and passkey on the same phone, %s',
    async role => {
      const u = await lostDevice({ role, app: true });
      const first = await signIn(u.email, u.password);
      expect(first.mfaRequired).toBe(true);
      await recover(u.id, first.challenge!);
      expect(await factors(u.id)).toEqual({ app: 0, passkeys: 0 });
      expect((await signIn(u.email, u.password)).access_token).toBeTruthy();
    }
  );
});

describe('what the new way does not open', () => {
  it('an unfinished authenticator setup cannot finish a sign-in with a valid code', async () => {
    const u = await seedUser();
    const s = await login(u);
    const enrol = await call('/mfa/enroll', {
      json: { password: u.password },
      bearer: s.body.access_token,
    });
    const { secret } = ((await enrol.json()) as { data: { secret: string } }).data;
    await env.DB.prepare(
      `INSERT INTO passkey_credentials (id, user_id, credential_id, public_key, counter, device_type, rp_id, name, created_at) VALUES (?1,?2,?1,'AAAA',0,'singleDevice','store.ebda.app','Phone',?3)`
    )
      .bind(`later-${u.id}`, u.id, new Date().toISOString())
      .run();
    const challenge = await passkeyChallenge(u.id);
    const res = await call('/login/mfa', { json: { challenge, code: await totpAt(secret) } });
    expect(res.status).toBe(401);
  });

  it('enrolling a passkey clears an authenticator setup that was never finished', async () => {
    const u = await seedUser();
    const s = await login(u);
    const bearer = s.body.access_token;
    await call('/mfa/enroll', { json: { password: u.password }, bearer });
    const secretOf = () =>
      env.DB.prepare(`SELECT mfa_secret FROM users WHERE id = ?1`)
        .bind(u.id)
        .first<{ mfa_secret: string | null }>();
    expect((await secretOf())!.mfa_secret).toBeTruthy();
    const headers = { origin: 'https://store.ebda.app' };
    const auth = await SoftAuthenticator.create();
    const opts = (await (
      await call('/passkey/register/options', {
        json: { password: u.password },
        bearer,
        headers,
      })
    ).json()) as { data: { challenge: string; rp: { id: string } } };
    const response = await auth.register(
      { challenge: opts.data.challenge, rpId: opts.data.rp.id },
      headers.origin
    );
    const done = await call('/passkey/register/verify', {
      json: { response, name: 'Phone', emailCode: await emailCodeFor(u, bearer) },
      bearer,
      headers,
    });
    expect(done.status).toBe(201);
    expect((await secretOf())!.mfa_secret).toBeNull();
  });

  it('a wrong code, or a finish before the 24 hours, keeps the passkey', async () => {
    const u = await lostDevice();
    const challenge = await passkeyChallenge(u.id);
    const started = await call('/mfa/recovery/start', { json: { challenge } });
    const { recovery } = ((await started.json()) as { data: { recovery: string } }).data;
    const code = fakes.mails.filter(m => m.kind === 'mfa_recovery').at(-1)!.code;
    expect((await call('/mfa/recovery/confirm', { json: { recovery, code } })).status).toBe(200);
    const early = await call('/mfa/recovery/complete', { json: { recovery, code } });
    expect(early.status).toBe(403);
    const wrong = await call('/mfa/recovery/complete', {
      json: { recovery, code: code === '000000' ? '000001' : '000000' },
    });
    expect(wrong.status).toBe(400);
    expect((await factors(u.id))!.passkeys).toBe(1);
  });

  it('the passkey-only challenge cannot finish a sign-in', async () => {
    const u = await lostDevice();
    const challenge = await passkeyChallenge(u.id);
    const res = await call('/login/mfa', { json: { challenge, code: '123456' } });
    expect(res.status).toBe(401);
  });

  it('a password just reset cannot start it, and the reset keeps the passkey', async () => {
    const u = await lostDevice();
    await call('/password/forgot', { json: { email: u.email } });
    const code = fakes.mails.at(-1)!.code;
    const newPassword = 'N3w!Passw0rdXY';
    expect(
      (await call('/password/reset', { json: { email: u.email, code, newPassword } })).status
    ).toBe(200);
    const challenge = await passkeyChallenge(u.id);
    const res = await call('/mfa/recovery/start', { json: { challenge } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'RECOVERY_PASSWORD_TOO_NEW'
    );
    expect((await factors(u.id))!.passkeys).toBe(1);
  });

  it('a platform admin is given no challenge, and a challenge would start nothing', async () => {
    const u = await lostDevice({ role: 'super_admin' });
    const first = await signIn(u.email, u.password);
    expect(first.secondFactorRequired).toBe(true);
    expect(first.challenge).toBeUndefined();
    const res = await call('/mfa/recovery/start', {
      json: { challenge: await passkeyChallenge(u.id) },
    });
    expect(res.status).toBe(202);
    expect(fakes.mails.filter(m => m.kind === 'mfa_recovery')).toHaveLength(0);
  });
});
