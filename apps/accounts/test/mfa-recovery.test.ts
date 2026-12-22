/**
 * MFA lost-device recovery (MFA-RECOVERY-24H-1222): mailbox proof, then a 24 h wait the owner can cancel. The wait is the whole
 * point: the "too early" test below is the mutation check (delete the eligible_at guard and it goes red).
 * Every step hangs off a sign-in (the challenge /login hands out), never off an address: see "someone who only knows the email".
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { call, emailCodeFor, fakes, login, seedUser } from './helpers';
import { SoftAuthenticator } from './authenticator';
import { totpAt } from '../src/totp';
import { eraseIdentity, exportIdentity, findUserById } from '../src/data';
import { completeRecovery } from '../src/mfa-recovery';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FAKE = 'x'.repeat(43);

beforeEach(() => {
  fakes.mails.length = 0;
  fakes.notices.length = 0;
  fakes.stores = [];
  fakes.failingMails.clear();
  fakes.noMailer = false;
});

type Creds = { email: string; password: string };

async function withMfa(over: Parameters<typeof seedUser>[0] = {}) {
  const u = await seedUser(over);
  const s = await login(u);
  const secret = (
    (await (
      await call('/mfa/enroll', { json: { password: u.password }, bearer: s.body.access_token })
    ).json()) as { data: { secret: string } }
  ).data.secret;
  const done = (await (
    await call('/mfa/enroll/verify', {
      json: { code: await totpAt(secret), emailCode: await emailCodeFor(u, s.body.access_token) },
      bearer: s.body.access_token,
    })
  ).json()) as { data: { backupCodes: string[] } };
  await ageAccount(u.id); // a password old enough to start a reset (MFA-RESET-RULE-1222)
  fakes.mails.length = 0;
  fakes.notices.length = 0;
  return { ...u, backupCodes: done.data.backupCodes, secret, token: s.body.access_token };
}

/** The row as last written `days` ago: what an account from before `password_changed_at` looks like. */
const ageAccount = (userId: string, days = 30) =>
  env.DB.prepare(`UPDATE users SET updated_at = ?2 WHERE id = ?1`)
    .bind(userId, new Date(Date.now() - days * DAY).toISOString())
    .run();

/** The next step's code: the step used to enrol is spent, and one step ahead is inside the accepted skew. */
const nextTotp = (secret: string) => totpAt(secret, Date.now() + 30_000);

const RP_ORIGIN = 'https://store.ebda.app';
const fromStore = () => ({ origin: RP_ORIGIN });

/** Registers a passkey on the session `bearer`; `proof` is whatever the enrolment policy asks of this account. */
async function addPasskey(
  u: Creds,
  bearer: string,
  proof: { code?: string; emailCode?: string }
): Promise<{ auth: SoftAuthenticator; status: number }> {
  const auth = await SoftAuthenticator.create();
  const opts = (await (
    await call('/passkey/register/options', {
      json: { password: u.password, code: proof.code },
      bearer,
      headers: fromStore(),
    })
  ).json()) as { data: { challenge: string; rp: { id: string } } };
  const response = await auth.register(
    { challenge: opts.data.challenge, rpId: opts.data.rp.id },
    RP_ORIGIN
  );
  const done = await call('/passkey/register/verify', {
    json: { response, name: 'Phone', emailCode: proof.emailCode },
    bearer,
    headers: fromStore(),
  });
  return { auth, status: done.status };
}

const mailOf = (kind: string) => fakes.mails.filter(m => m.kind === kind);

/** What a fresh page load does: password sign-in, then "Lost your device?" with the challenge it got. */
async function challengeOf(u: Creds): Promise<string> {
  const res = await call('/login', { json: { email: u.email, password: u.password } });
  return ((await res.json()) as { data: { challenge: string } }).data.challenge;
}
const startWith = (challenge: string) => call('/mfa/recovery/start', { json: { challenge } });
const start = async (u: Creds) => startWith(await challengeOf(u));
type Opened = { data: { status: string; recovery: string; eligibleAt?: string } };
const open = async (u: Creds) => {
  const res = await start(u);
  expect(res.status).toBe(202);
  return ((await res.json()) as Opened).data;
};
const step = (path: 'confirm' | 'complete', recovery: string, code: string, ip?: string) =>
  call(`/mfa/recovery/${path}`, {
    json: { recovery, code },
    ...(ip ? { headers: { 'cf-connecting-ip': ip } } : {}),
  });
/** What the button on the page the mail opens does. */
const cancel = (secret: string, ip?: string) =>
  call('/mfa/recovery/cancel', {
    json: { secret },
    ...(ip ? { headers: { 'cf-connecting-ip': ip } } : {}),
  });
const not = (code: string) => (code === '000000' ? '000001' : '000000');

/** start + confirm; returns the page's token, the mailbox code and the secret in the cancel mail's link. */
async function scheduled(u: Creds) {
  const { recovery } = await open(u);
  const code = mailOf('mfa_recovery').at(-1)!.code;
  const res = await step('confirm', recovery, code);
  expect(res.status).toBe(200);
  const cancelSecret = mailOf('mfa_recovery_cancel').at(-1)!.code;
  return { recovery, code, cancelSecret, res };
}

const row = (userId: string) =>
  env.DB.prepare(
    `SELECT * FROM mfa_recovery_requests WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 1`
  )
    .bind(userId)
    .first<Record<string, number | string | null>>();
const mfaOn = async (userId: string) =>
  (await env.DB.prepare(`SELECT mfa_enabled AS e, mfa_backup_codes AS b FROM users WHERE id = ?1`)
    .bind(userId)
    .first<{ e: number; b: string }>())!;
const makeEligible = (userId: string) =>
  env.DB.prepare(
    `UPDATE mfa_recovery_requests SET eligible_at = ?2, expires_at = ?3 WHERE user_id = ?1`
  )
    .bind(userId, Date.now() - 1000, Date.now() + HOUR)
    .run();

describe('someone who only knows the email', () => {
  it('cannot use up the finish code or the cancel link: the owner still cancels, or still finishes', async () => {
    for (const end of ['cancel', 'complete'] as const) {
      const u = await withMfa();
      const { code, cancelSecret } = await scheduled(u);
      const before = await row(u.id);
      for (const path of ['confirm', 'cancel', 'complete'] as const)
        for (let i = 0; i < 6; i++) {
          const ip = `198.51.100.${i}`;
          await call(`/mfa/recovery/${path}`, {
            json: { email: u.email, code: '123456' },
            headers: { 'cf-connecting-ip': ip },
          });
          if (path === 'cancel') await cancel(FAKE, ip);
          else await step(path, FAKE, '123456', ip);
        }
      expect(await row(u.id)).toEqual(before); // not one attempt was counted against the owner's request
      await makeEligible(u.id);
      if (end === 'cancel') expect((await cancel(cancelSecret)).status).toBe(200);
      else expect((await step(end, (await open(u)).recovery, code)).status).toBe(200);
      expect((await mfaOn(u.id)).e).toBe(end === 'cancel' ? 1 : 0);
    }
  });

  it('gets the same answer for an account with a waiting request, one without MFA and an unknown address, and mails nobody', async () => {
    const waiting = await withMfa();
    await scheduled(waiting);
    const plain = await seedUser();
    fakes.mails.length = 0;
    for (const path of ['start', 'confirm', 'complete']) {
      const answers = new Set<string>();
      for (const email of [waiting.email, plain.email, 'nobody@example.com']) {
        const res = await call(`/mfa/recovery/${path}`, {
          json: { email, challenge: FAKE, recovery: FAKE, code: '123456' },
        });
        answers.add(`${res.status} ${await res.text()}`);
      }
      expect([...answers], path).toHaveLength(1);
      expect([...answers][0], path).toMatch(/^401 .*INVALID_CHALLENGE/);
    }
    expect(fakes.mails).toEqual([]);
  });
});

describe('an owner who left the page', () => {
  it('comes back in a fresh page load and FINISHES after the wait, with the same code and no new mail', async () => {
    const u = await withMfa();
    const { code } = await scheduled(u);
    await makeEligible(u.id);
    const clock = (await row(u.id))!.eligible_at as number;
    fakes.mails.length = 0;
    const back = await open(u); // a new sign-in: nothing kept from the first visit
    expect(back.status).toBe('waiting');
    expect(Date.parse(back.eligibleAt!)).toBe(clock);
    expect(fakes.mails).toEqual([]);
    expect((await step('complete', back.recovery, code)).status).toBe(200);
    expect((await mfaOn(u.id)).e).toBe(0);
  });

  it('comes back during the wait and CANCELS; coming back never moves the 24 h clock', async () => {
    const u = await withMfa();
    const { code, cancelSecret } = await scheduled(u);
    const before = await row(u.id);
    const back = await open(u);
    expect(Date.parse(back.eligibleAt!)).toBe(before!.eligible_at);
    expect(await row(u.id)).toEqual(before);
    expect((await step('complete', back.recovery, code)).status).toBe(403); // the wait still holds
    expect((await cancel(cancelSecret)).status).toBe(200); // coming back did not replace the mailed link
    expect((await row(u.id))!.cancelled_reason).toBe('owner');
  });

  it('a page left open keeps working after the wait', async () => {
    const u = await withMfa();
    const { recovery } = await scheduled(u);
    const t = await env.DB.prepare(
      `SELECT max(expires_at) AS e FROM challenges WHERE user_id = ?1 AND kind = 'mfa-recovery'`
    )
      .bind(u.id)
      .first<{ e: number }>();
    expect(t!.e).toBe((await row(u.id))!.expires_at);
    expect(recovery.length).toBeGreaterThan(40);
  });

  it('a normal sign-in challenge is not a recovery token, and a recovery token is not a sign-in challenge', async () => {
    const u = await withMfa();
    const challenge = await challengeOf(u);
    const { recovery } = ((await (await startWith(challenge)).json()) as Opened).data;
    expect((await step('confirm', challenge, '123456')).status).toBe(401);
    expect((await startWith(recovery)).status).toBe(401);
    // starting a recovery does not spend the sign-in: the person can still go back and use a backup code
    const ok = await call('/login/mfa', { json: { challenge, backupCode: u.backupCodes[0] } });
    expect(ok.status).toBe(200);
    // ...and that sign-in ends the recovery token
    expect((await step('confirm', recovery, '123456')).status).toBe(401);
  });
});

describe('start: mail only for an eligible account', () => {
  it('a super admin gets the same shape of answer and no mail', async () => {
    // a platform admin enrols only with an operator token, so switch the factor on in the test database
    const admin = await seedUser({ role: 'super_admin' });
    await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'sealed' WHERE id = ?1`)
      .bind(admin.id)
      .run();
    const data = await open(admin);
    expect(data).toEqual({ status: 'sent_if_eligible', recovery: expect.any(String) });
    expect(fakes.mails).toEqual([]);
  });

  it('an eligible owner gets exactly one mailbox code (30 min) and an audit row', async () => {
    const u = await withMfa();
    await open(u);
    expect(mailOf('mfa_recovery')).toEqual([
      expect.objectContaining({
        to: u.email,
        ttlMinutes: 30,
        code: expect.stringMatching(/^\d{6}$/),
      }),
    ]);
    const a = await env.DB.prepare(`SELECT event FROM mfa_recovery_audit WHERE user_id = ?1`)
      .bind(u.id)
      .all();
    expect(a.results.map(r => r.event)).toContain('mfa_recovery_requested');
    // no code, no hash anywhere in the audit table
    const all = JSON.stringify(
      (await env.DB.prepare(`SELECT * FROM mfa_recovery_audit WHERE user_id = ?1`).bind(u.id).all())
        .results
    );
    expect(all).not.toContain(mailOf('mfa_recovery')[0].code);
  });

  it('is rate limited per account: the 4th start in the window is 429', async () => {
    const u = await withMfa();
    for (let i = 0; i < 3; i++) expect((await start(u)).status).toBe(202);
    expect((await start(u)).status).toBe(429);
  });
});

describe('confirm: proves the mailbox and starts the 24 h clock', () => {
  it('a wrong code is refused; the right one schedules the reset 24 h out and mails the cancel code', async () => {
    const u = await withMfa();
    const { recovery } = await open(u);
    const code = mailOf('mfa_recovery')[0].code;
    expect((await step('confirm', recovery, not(code))).status).toBe(400);
    const res = await step('confirm', recovery, code);
    expect(res.status).toBe(200);
    const eligibleAt = Date.parse(
      ((await res.json()) as { data: { eligibleAt: string } }).data.eligibleAt
    );
    expect(Math.abs(eligibleAt - (Date.now() + 24 * HOUR))).toBeLessThan(60_000);
    expect(mailOf('mfa_recovery_cancel')).toHaveLength(1);
    // the authenticator is untouched
    expect((await mfaOn(u.id)).e).toBe(1);
  });

  it('five wrong codes burn the request: the right one no longer works', async () => {
    const u = await withMfa();
    const { recovery } = await open(u);
    const code = mailOf('mfa_recovery')[0].code;
    for (let i = 0; i < 5; i++) await step('confirm', recovery, not(code), '10.9.9.9');
    expect((await step('confirm', recovery, code)).status).toBe(400);
  });

  it('an expired mailbox code (over 30 min) is refused', async () => {
    const u = await withMfa();
    const { recovery } = await open(u);
    const code = mailOf('mfa_recovery')[0].code;
    await env.DB.prepare(
      `UPDATE mfa_recovery_requests SET confirm_expires_at = ?2 WHERE user_id = ?1`
    )
      .bind(u.id, Date.now() - 1000)
      .run();
    expect((await step('confirm', recovery, code)).status).toBe(400);
  });
});

describe('no cancel mail, no clock: that mail is how the owner learns of the request', () => {
  it.each(['the send fails', 'there is no mailer'])(
    '%s: nothing is pending, nothing can be finished, and a new start works',
    async how => {
      const u = await withMfa();
      const { recovery } = await open(u);
      const code = mailOf('mfa_recovery')[0].code;
      if (how === 'the send fails') fakes.failingMails.add('mfa_recovery_cancel');
      else fakes.noMailer = true;
      const factor = await mfaOn(u.id); // two-step on, with its backup codes

      const res = await step('confirm', recovery, code);
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(text).toContain('TRY_AGAIN_LATER');
      expect(text.toLowerCase()).not.toMatch(/mail|account|user|eligible/); // says nothing about whose request it was
      expect(text).not.toContain(u.email);

      expect(await row(u.id)).toMatchObject({
        confirmed_at: null,
        eligible_at: null,
        expires_at: null,
        cancelled_reason: 'mail-failed',
      });
      expect((await step('complete', recovery, code)).status).toBe(400);
      expect((await step('confirm', recovery, code)).status).toBe(400);
      expect(await mfaOn(u.id)).toEqual(factor); // nothing was removed
      expect(factor.e).toBe(1);

      fakes.failingMails.clear();
      fakes.noMailer = false;
      expect((await open(u)).status).toBe('sent_if_eligible'); // not 'waiting'
      const again = await scheduled(u);
      expect((await cancel(again.cancelSecret)).status).toBe(200);
    }
  );

  it.each(['mfa_recovery', 'mfa_recovery_cancel'])(
    'a failed %s send is logged without the address the provider quoted',
    async kind => {
      const u = await withMfa();
      const lines = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        fakes.failingMails.add(kind);
        const { recovery } = await open(u);
        if (kind === 'mfa_recovery_cancel')
          await step('confirm', recovery, mailOf('mfa_recovery')[0].code);
        await vi.waitFor(() => expect(lines).toHaveBeenCalled());
        const logged = lines.mock.calls.flat().join(' ');
        expect(logged).toContain('"error":"Error"');
        expect(logged.toLowerCase()).not.toContain(u.email.toLowerCase());
      } finally {
        lines.mockRestore();
      }
    }
  );

  it('while the mail is broken an outsider still gets the one 401', async () => {
    const u = await withMfa();
    await open(u);
    fakes.failingMails.add('mfa_recovery_cancel');
    const answers = new Set<string>();
    for (const email of [u.email, 'nobody@example.com']) {
      const res = await call('/mfa/recovery/confirm', {
        json: { email, recovery: FAKE, code: '123456' },
      });
      answers.add(`${res.status} ${await res.text()}`);
    }
    expect([...answers]).toHaveLength(1);
    expect([...answers][0]).toMatch(/^401 .*INVALID_CHALLENGE/);
  });

  it('two confirms at once mail one cancel link, and that link works', async () => {
    const u = await withMfa();
    const { recovery } = await open(u);
    const code = mailOf('mfa_recovery')[0].code;
    const both = await Promise.all([
      step('confirm', recovery, code),
      step('confirm', recovery, code),
    ]);
    expect(both.map(r => r.status).sort()).toEqual([200, 400]);
    expect(mailOf('mfa_recovery_cancel')).toHaveLength(1);
    expect((await cancel(mailOf('mfa_recovery_cancel')[0].code)).status).toBe(200);
  });
});

describe('complete: only after the 24 h wait (the cooling-off mutation check)', () => {
  it('TOO EARLY: the right code before 24 h is refused with RECOVERY_WAITING and nothing changes', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    const res = await step('complete', recovery, code);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string; eligibleAt: string } };
    expect(body.error.code).toBe('RECOVERY_WAITING');
    expect(Date.parse(body.error.eligibleAt)).toBeGreaterThan(Date.now() + 23 * HOUR);
    const m = await mfaOn(u.id);
    expect(m.e).toBe(1);
    expect(JSON.parse(m.b)).toHaveLength(10);
    // asking early does not burn the attempts: the same code still works once the wait is over
    for (let i = 0; i < 6; i++) await step('complete', recovery, code);
    await makeEligible(u.id);
    expect((await step('complete', recovery, code)).status).toBe(200);
  });

  it('after 24 h: removes the authenticator and recovery codes, ends every session, tells the owner, single use', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    await makeEligible(u.id);
    expect((await step('complete', recovery, code)).status).toBe(200);
    const m = await mfaOn(u.id);
    expect(m.e).toBe(0);
    expect(JSON.parse(m.b)).toEqual([]);
    const live = await env.DB.prepare(
      `SELECT count(*) AS n FROM sessions WHERE user_id = ?1 AND revoked_at IS NULL`
    )
      .bind(u.id)
      .first<{ n: number }>();
    expect(live!.n).toBe(0);
    expect(fakes.notices).toEqual([
      expect.objectContaining({ to: u.email, kind: 'credential_changed', change: 'mfa_disabled' }),
    ]);
    const events = (
      await env.DB.prepare(`SELECT event FROM mfa_recovery_audit WHERE user_id = ?1`)
        .bind(u.id)
        .all()
    ).results.map(r => r.event);
    expect(events).toEqual(
      expect.arrayContaining([
        'mfa_recovery_requested',
        'mfa_recovery_confirmed',
        'mfa_recovery_completed',
      ])
    );
    expect((await step('complete', recovery, code)).status).toBe(401); // the token died with the request
  });

  it('a worker that stops right after the reset is written leaves no old session behind', async () => {
    const u = await withMfa();
    const { code } = await scheduled(u);
    await makeEligible(u.id);
    const liveRows = async (table: 'sessions' | 'refresh_tokens') =>
      (await env.DB.prepare(
        `SELECT count(*) AS n FROM ${table} WHERE user_id = ?1 AND revoked_at IS NULL`
      )
        .bind(u.id)
        .first<{ n: number }>())!.n;
    expect(await liveRows('sessions')).toBeGreaterThan(0);
    expect(await liveRows('refresh_tokens')).toBeGreaterThan(0);

    // the database answers up to and including the first batch, then the worker is gone
    let stopped = false;
    const dies: D1Database = new Proxy(env.DB, {
      get(db, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (stopped) throw new Error('worker stopped');
            const out = await db.batch(statements);
            stopped = true;
            return out;
          };
        if (key === 'prepare')
          return (sql: string) => {
            if (stopped) throw new Error('worker stopped');
            return db.prepare(sql);
          };
        return Reflect.get(db, key);
      },
    });
    const user = await findUserById(env.DB, u.id);
    await completeRecovery(dies, user, code).catch(() => undefined);

    expect((await mfaOn(u.id)).e).toBe(0);
    expect(await liveRows('sessions')).toBe(0);
    expect(await liveRows('refresh_tokens')).toBe(0);
    const audited = await env.DB.prepare(
      `SELECT count(*) AS n FROM mfa_recovery_audit WHERE user_id = ?1 AND event = 'mfa_recovery_completed'`
    )
      .bind(u.id)
      .first<{ n: number }>();
    expect(audited!.n).toBe(1);
  });

  it('past the 24 h completion window the request is dead', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    await env.DB.prepare(
      `UPDATE mfa_recovery_requests SET eligible_at = ?2, expires_at = ?3 WHERE user_id = ?1`
    )
      .bind(u.id, Date.now() - 49 * HOUR, Date.now() - HOUR)
      .run();
    expect((await step('complete', recovery, code)).status).toBe(400);
    expect((await mfaOn(u.id)).e).toBe(1);
  });

  it('five wrong codes stop it for good, whatever the address: the code removes a factor, so its guesses stay capped', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    await makeEligible(u.id);
    for (let i = 0; i < 5; i++)
      expect((await step('complete', recovery, not(code), `203.0.${i}.1`)).status).toBe(400);
    expect((await step('complete', recovery, code)).status).toBe(400);
    expect((await mfaOn(u.id)).e).toBe(1);
  });
});

describe('PDPL: the recovery audit trail', () => {
  it('is exported with the admin audit, and erasure keeps the event but not the address', async () => {
    const u = await withMfa();
    await open(u);
    const out = await exportIdentity(env.DB, u.id);
    expect(out.admin_audit).toEqual([
      expect.objectContaining({ event: 'mfa_recovery_requested', email: u.email.toLowerCase() }),
    ]);
    expect(await eraseIdentity(env.DB, u.id)).toEqual({ erased: true, remaining: 0 });
    const left = await env.DB.prepare(`SELECT email FROM mfa_recovery_audit WHERE user_id = ?1`)
      .bind(u.id)
      .all();
    expect(left.results).toEqual([{ email: 'erased' }]);
  });
});

describe('the owner can stop it: the button in the cancel mail (MFA-CANCEL-LINK-1222)', () => {
  it('the mail carries a secret of 256 random bits, and only its hash is stored', async () => {
    const u = await withMfa();
    const { cancelSecret } = await scheduled(u);
    expect(cancelSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = JSON.stringify(await row(u.id));
    expect(stored).not.toContain(cancelSecret);
    expect((await row(u.id))!.cancel_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the secret alone stops a waiting reset: no sign-in, and none is given', async () => {
    const u = await withMfa();
    const { recovery, code, cancelSecret } = await scheduled(u);
    const res = await cancel(cancelSecret);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.json()).toEqual({ success: true, data: { cancelled: true } });
    await makeEligible(u.id);
    expect((await step('complete', recovery, code)).status).toBe(400);
    expect((await mfaOn(u.id)).e).toBe(1);
  });

  it('opening the link alone does not cancel (mail scanners open links)', async () => {
    const u = await withMfa();
    const { cancelSecret } = await scheduled(u);
    const before = await row(u.id);
    for (const path of [
      '/login?lang=en',
      `/login?lang=en&cancel=${cancelSecret}`,
      `/mfa/recovery/cancel?secret=${cancelSecret}`,
    ])
      await call(path, { method: 'GET' });
    expect(await row(u.id)).toEqual(before);
  });

  it('a used, old or wrong secret does nothing, with one answer for all', async () => {
    const used = await withMfa();
    const first = await scheduled(used);
    expect((await cancel(first.cancelSecret)).status).toBe(200);

    const old = await withMfa();
    const stale = await scheduled(old);
    await env.DB.prepare(`UPDATE mfa_recovery_requests SET expires_at = ?2 WHERE user_id = ?1`)
      .bind(old.id, Date.now() - 1000)
      .run();

    const live = await withMfa();
    await scheduled(live);
    const before = await row(live.id);

    const answers = new Set<string>();
    for (const secret of [first.cancelSecret, stale.cancelSecret, FAKE]) {
      const res = await cancel(secret);
      answers.add(`${res.status} ${await res.text()}`);
    }
    expect([...answers]).toHaveLength(1);
    expect([...answers][0]).toMatch(/^400 .*INVALID_LINK/);
    expect(await row(live.id)).toEqual(before);
    expect((await row(old.id))!.cancelled_at).toBeNull();
  });

  it('wrong guesses never block the right secret, not even from the same address', async () => {
    const u = await withMfa();
    const { cancelSecret } = await scheduled(u);
    const ip = '203.0.113.9';
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await cancel(FAKE, ip)).status);
    expect(statuses.at(-1)).toBe(429); // the flood itself is limited, per address
    expect((await cancel(FAKE, '203.0.113.10')).status).toBe(400);
    expect((await cancel(cancelSecret, ip)).status).toBe(200);
  });

  it('the secret is in no log line and no audit row', async () => {
    const u = await withMfa();
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m =>
      vi.spyOn(console, m).mockImplementation(() => {})
    );
    try {
      const { cancelSecret } = await scheduled(u);
      await cancel(`${cancelSecret}x`);
      expect((await cancel(cancelSecret)).status).toBe(200);
      expect(spies.flatMap(s => s.mock.calls.flat()).join(' ')).not.toContain(cancelSecret);
      const audit = await env.DB.prepare(`SELECT * FROM mfa_recovery_audit WHERE user_id = ?1`)
        .bind(u.id)
        .all();
      expect(JSON.stringify(audit.results)).not.toContain(cancelSecret);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it('a successful MFA sign-in (the device is not lost) cancels a waiting reset', async () => {
    const u = await withMfa();
    await scheduled(u);
    const ok = await call('/login/mfa', {
      json: { challenge: await challengeOf(u), backupCode: u.backupCodes[0] },
    });
    expect(ok.status).toBe(200);
    expect((await row(u.id))!.cancelled_reason).toBe('mfa-signin');
    expect((await mfaOn(u.id)).e).toBe(1);
  });

  it('a password reset cancels a waiting reset (both only need the mailbox) and ends its tokens', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    await call('/password/forgot', { json: { email: u.email } });
    const resetCode = mailOf('password_reset').at(-1)!.code;
    const res = await call('/password/reset', {
      json: { email: u.email, code: resetCode, newPassword: 'An0ther!Passw0rd' },
    });
    expect(res.status).toBe(200);
    expect((await row(u.id))!.cancelled_reason).toBe('password-reset');
    expect((await step('complete', recovery, code)).status).toBe(401);
  });
});

describe('a working device ends a waiting reset: the owner does not need the mail', () => {
  /** The reset is dead even once its wait would be over, and the second factor is still on. */
  async function expectEnded(userId: string, recovery: string, code: string, reason: string) {
    expect((await row(userId))!.cancelled_reason).toBe(reason);
    await makeEligible(userId);
    expect((await step('complete', recovery, code)).status).toBe(401);
  }

  it('signing in with a passkey', async () => {
    const u = await seedUser();
    const s = await login(u);
    const { auth, status } = await addPasskey(u, s.body.access_token, {
      emailCode: await emailCodeFor(u, s.body.access_token),
    });
    expect(status).toBe(201);
    await env.DB.prepare(`UPDATE users SET mfa_enabled = 1, mfa_secret = 'sealed' WHERE id = ?1`)
      .bind(u.id)
      .run();
    await ageAccount(u.id);
    const { recovery, code } = await scheduled(u);
    const options = (await (
      await call('/passkey/login/options', { method: 'POST', headers: fromStore() })
    ).json()) as { data: { challenge: string; rpId: string } };
    const response = await auth.assert(
      { challenge: options.data.challenge, rpId: options.data.rpId },
      RP_ORIGIN,
      u.id
    );
    const signedIn = await call('/passkey/login/verify', {
      json: { response },
      headers: fromStore(),
    });
    expect(signedIn.status).toBe(200);
    await expectEnded(u.id, recovery, code, 'mfa-signin');
    expect((await mfaOn(u.id)).e).toBe(1);
  });

  it('adding a passkey from a session that is still open', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    const { status } = await addPasskey(u, u.token, { code: await nextTotp(u.secret) });
    expect(status).toBe(201);
    await expectEnded(u.id, recovery, code, 'factor-enrolled');
    expect((await mfaOn(u.id)).e).toBe(1);
  });

  it('turning two-step sign-in off with the authenticator (nothing is left to remove later)', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    const res = await call('/mfa/disable', {
      json: { password: u.password, code: await nextTotp(u.secret) },
      bearer: u.token,
    });
    expect(res.status).toBe(200);
    await expectEnded(u.id, recovery, code, 'mfa-disabled');
  });
});

describe('only the password, at least 7 days old, can start a reset (MFA-RESET-RULE-1222)', () => {
  type Refusal = { code: string; availableFrom: string | null };
  const daysAgo = (days: number) => Date.now() - days * DAY;
  const changedAt = async (userId: string) =>
    (await env.DB.prepare(`SELECT password_changed_at AS at FROM users WHERE id = ?1`)
      .bind(userId)
      .first<{ at: number | null }>())!.at;
  const setPasswordHash = (userId: string, hash: string) =>
    env.DB.prepare(`UPDATE users SET password_hash = ?2 WHERE id = ?1`).bind(userId, hash).run();

  async function emailedCodeChallenge(u: Creds): Promise<string> {
    await call('/login/code/request', { json: { email: u.email, aud: 'store' } });
    const code = mailOf('login_code').at(-1)!.code;
    const res = await call('/login/code/verify', {
      json: { email: u.email, code, aud: 'store' },
    });
    return ((await res.json()) as { data: { challenge: string } }).data.challenge;
  }

  /** Refused with a reason: no token, no mail, no request. */
  async function refusal(challenge: string, userId: string): Promise<Refusal> {
    fakes.mails.length = 0;
    const res = await startWith(challenge);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { data?: unknown; error: Refusal };
    expect(body.data).toBeUndefined();
    expect(fakes.mails).toEqual([]);
    expect(await row(userId)).toBeNull();
    return body.error;
  }

  it('a sign-in by emailed code cannot start one, however old the password is', async () => {
    const u = await withMfa();
    expect(await refusal(await emailedCodeChallenge(u), u.id)).toEqual({
      code: 'RECOVERY_NEEDS_PASSWORD',
      availableFrom: null,
    });
  });

  it('an account from before the column existed counts from the last write of its row', async () => {
    const u = await withMfa();
    expect(await changedAt(u.id)).toBeNull();
    await ageAccount(u.id, 6);
    const challenge = await challengeOf(u);
    const refused = await refusal(challenge, u.id);
    expect(refused.code).toBe('RECOVERY_PASSWORD_TOO_NEW');
    expect(Math.abs(Date.parse(refused.availableFrom!) - (daysAgo(6) + 7 * DAY))).toBeLessThan(
      60_000
    );
    await ageAccount(u.id, 8);
    expect((await start(u)).status).toBe(202);
  });

  it('a password set through the mailbox waits 7 days, and editing the profile does not move that', async () => {
    const u = await withMfa();
    await call('/password/forgot', { json: { email: u.email } });
    const code = mailOf('password_reset').at(-1)!.code;
    const password = 'N3w!Passw0rdXY';
    const reset = await call('/password/reset', {
      json: { email: u.email, code, newPassword: password },
    });
    expect(reset.status).toBe(200);
    expect(Math.abs((await changedAt(u.id))! - Date.now())).toBeLessThan(60_000);

    const owner = { email: u.email, password };
    await ageAccount(u.id, 30); // an old updated_at must not override the recorded change
    expect((await refusal(await challengeOf(owner), u.id)).code).toBe('RECOVERY_PASSWORD_TOO_NEW');
    const byCode = await refusal(await emailedCodeChallenge(u), u.id);
    expect(byCode.code).toBe('RECOVERY_NEEDS_PASSWORD');
    expect(Date.parse(byCode.availableFrom!)).toBeGreaterThan(Date.now() + 6 * DAY);

    await env.DB.prepare(`UPDATE users SET password_changed_at = ?2 WHERE id = ?1`)
      .bind(u.id, daysAgo(8))
      .run();
    expect((await start(owner)).status).toBe(202);
  });

  it('a password that changes after the start, by any path, stops the finish', async () => {
    const u = await withMfa();
    const { recovery, code } = await scheduled(u);
    await makeEligible(u.id);
    await setPasswordHash(u.id, 'written-by-a-path-that-cancels-nothing');
    expect((await step('complete', recovery, code)).status).toBe(400);
    expect((await mfaOn(u.id)).e).toBe(1);
  });
});
