// The language of a shopper's account mails, through the auth routes on workerd with a real StoreDO and the platform D1.
// Real: the routes, AuthService, the customer auth flows, EmailService (subject, body and link). Captured: the transport, so no
// mail leaves. Stubbed: the rate limiters and the audit write.
// Rule: the page's language, else the stored one, else the shop's default. Stored at sign-up and by a completed sign-in only.
import { createServer } from 'node:http';
import express from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { handleAsNodeRequest } from 'cloudflare:node';
import { encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { NextFunction, Request, Response } from 'express';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// per shop: a mail leaves after the answer, so one of an earlier test may arrive late
const mails = vi.hoisted(() => ({}) as Record<string, Array<{ subject: string; html: string }>>);
vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/services/store-mailer.service', async orig => ({
  ...(await orig<object>()),
  StoreMailer: {
    sendBrandedEmail: async (s: string, m: { subject: string; html: string }) => {
      (mails[s] ??= []).push(m);
      return { id: 'captured' };
    },
  },
}));
vi.mock('../src/middleware/security', async orig => {
  const pass = (_q: Request, _s: Response, next: NextFunction) => next();
  return {
    ...(await orig<object>()),
    auditLog: vi.fn(async () => undefined),
    authLimiter: pass,
    authIpFailureLimiter: pass,
    authIpAllLimiter: pass,
    authEmailAddressLimiter: pass,
    resetEmailLimiter: pass,
    verifyEmailLimiter: pass,
  };
});

import '../src/lib/store-scope-resolver';
import authRoutes from '../src/routes/auth.routes';
import { CustomerAuthClient } from '../src/lib/customer-auth';
import { registerPlatformRouter } from '../src/services/platform/router';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4881;
const PASSWORD = 'Shopper-Pass-4821';
const ARABIC = /[؀-ۿ]/;

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  registerPlatformRouter();
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  for (const key of [
    'customer_auth_cutover.__all',
    'platform_cutover.access',
    'platform_cutover.platform',
  ])
    await e.PLATFORM_DB.prepare(
      `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?1, '{"on":true}')`
    )
      .bind(key)
      .run();
  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  app.use(
    (
      err: { statusCode?: number; code?: string; name?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) =>
      res
        .status(err.name === 'ZodError' ? 400 : (err.statusCode ?? 500))
        .json({ error: { code: err.code } })
  );
  createServer(app).listen(PORT);
});

async function post(path: string, data: object) {
  const body = JSON.stringify(data);
  const res = await runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://x/auth${path}`, {
          method: 'POST',
          // body-parser reads a body only when its length is named
          headers: {
            'content-type': 'application/json',
            'content-length': String(new TextEncoder().encode(body).length),
          },
          body,
        })
      )
  );
  return { status: res.status, text: await res.text() };
}

async function shop(defaultLanguage: 'ar' | 'en') {
  const id = crypto.randomUUID();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, ?2, 'do', 'active', ?3, ?3)"
  )
    .bind(id, `owner-${id}`, Date.now())
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const sql = (q: string, ...p: unknown[]) =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(q, ...p).toArray() as Array<Record<string, unknown>>
    );
  await sql(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'o')`,
    id,
    id
  );
  await sql(
    'INSERT OR REPLACE INTO store_config (store_id, settings) VALUES (?, ?)',
    id,
    JSON.stringify({ defaultLanguage })
  );
  const send = (path: string, email: string, extra: object = {}) =>
    post(path, { email, storeId: id, ...extra });
  return {
    id,
    sql,
    send,
    signUp: (email: string, extra: object = {}) =>
      send('/register', email, { password: PASSWORD, firstName: 'Mona', lastName: 'A', ...extra }),
    stored: async (email: string) =>
      (await sql('SELECT language FROM _cauth_users WHERE email = ?', email))[0]?.language,
    /** The resend gap is measured from the last link. */
    ageLinks: () => sql('UPDATE _cauth_tokens SET created_at = created_at - 3600000'),
    verify: () => sql('UPDATE _cauth_users SET email_verified = 1'),
  };
}

/** The one captured mail, in this language from the subject to the link. */
async function expectOneMail(shopId: string, language: 'ar' | 'en', path: string) {
  await vi.waitFor(() => expect(mails[shopId] ?? []).toHaveLength(1), { timeout: 5000 });
  const [m] = mails[shopId]!.splice(0);
  expect(ARABIC.test(m!.subject), m!.subject).toBe(language === 'ar');
  expect(m!.html).toContain(`/${language}${path}`);
  expect(m!.html).not.toContain(`/${language === 'ar' ? 'en' : 'ar'}${path}`);
}

describe('sign-up', () => {
  it.each([
    ['an Arabic page of an English shop', 'en', 'ar'],
    ['an English page of an Arabic shop', 'ar', 'en'],
  ] as const)('%s: mail, link and stored language follow the page', async (_n, dflt, page) => {
    const s = await shop(dflt);
    expect((await s.signUp('mona@x.test', { language: page })).status).toBeLessThan(300);
    await expectOneMail(s.id, page, '/auth/verify-email');
    expect(await s.stored('mona@x.test')).toBe(page);
  });

  it.each(['ar', 'en'] as const)('no language sent: the shop default (%s)', async dflt => {
    const s = await shop(dflt);
    await s.signUp('mona@x.test');
    await expectOneMail(s.id, dflt, '/auth/verify-email');
    expect(await s.stored('mona@x.test')).toBe(dflt);
  });

  it('any other value is refused and creates nothing', async () => {
    const s = await shop('ar');
    for (const language of ['fr', 'AR', '', 1, { not: 'ar' }])
      expect((await s.signUp('mona@x.test', { language })).status, String(language)).toBe(400);
    expect((await s.signUp('other@x.test', { language: 'ar' })).status).toBeLessThan(300);
    expect(await s.stored('mona@x.test')).toBeUndefined();
  });

  it('a second sign-up with a known address answers the same and leaves its stored language', async () => {
    const s = await shop('ar');
    const first = await s.signUp('mona@x.test', { language: 'ar' });
    await expectOneMail(s.id, 'ar', '/auth/verify-email');
    const again = await s.signUp('mona@x.test', { language: 'en' });
    expect(again).toEqual(first);
    await expectOneMail(s.id, 'en', '/auth/login');
    expect(await s.stored('mona@x.test')).toBe('ar');
  });
});

describe('asked for without being signed in', () => {
  for (const [path, link] of [
    ['/forgot-password', '/auth/reset-password'],
    ['/resend-verification', '/auth/verify-email'],
  ] as const) {
    it(`${path}: this mail follows the page, the stored language stays`, async () => {
      const s = await shop('ar');
      await s.signUp('mona@x.test', { language: 'ar' });
      await expectOneMail(s.id, 'ar', '/auth/verify-email');

      await s.ageLinks();
      await s.send(path, 'mona@x.test', { language: 'en' });
      await expectOneMail(s.id, 'en', link);
      expect(await s.stored('mona@x.test')).toBe('ar');

      // none, or a value that is no language: the stored one
      for (const extra of [{}, { language: 'fr' }, { language: { not: 'ar' } }]) {
        await s.ageLinks();
        await s.send(path, 'mona@x.test', extra);
        await expectOneMail(s.id, 'ar', link);
      }
      expect(await s.stored('mona@x.test')).toBe('ar');
    });

    it(`${path}: known and unknown addresses get the same answer, whatever the language`, async () => {
      const s = await shop('ar');
      await s.signUp('mona@x.test', { language: 'ar' });
      const answers = new Set<string>();
      for (const email of ['mona@x.test', 'nobody@x.test'])
        for (const extra of [{}, { language: 'ar' }, { language: 'en' }, { language: 'fr' }]) {
          await s.ageLinks();
          answers.add(JSON.stringify(await s.send(path, email, extra)));
        }
      expect([...answers]).toHaveLength(1);
      expect(JSON.parse([...answers][0]!).status).toBe(200);
    });
  }
});

describe('sign-in', () => {
  const signIn = (s: Awaited<ReturnType<typeof shop>>, password: string, extra: object) =>
    s.send('/login', 'mona@x.test', { password, ...extra });

  it('only a completed one stores the language of the page', async () => {
    const s = await shop('ar');
    await s.signUp('mona@x.test', { language: 'en' });
    // not confirmed yet: refused, nothing stored
    expect((await signIn(s, PASSWORD, { language: 'ar' })).status).toBe(403);
    expect(await s.stored('mona@x.test')).toBe('en');
    await s.verify();
    expect((await signIn(s, 'Wrong-Pass-4821', { language: 'ar' })).status).toBe(401);
    expect(await s.stored('mona@x.test')).toBe('en');
    expect((await signIn(s, PASSWORD, {})).status).toBe(200);
    expect(await s.stored('mona@x.test')).toBe('en');
    expect((await signIn(s, PASSWORD, { language: 'ar' })).status).toBe(200);
    expect(await s.stored('mona@x.test')).toBe('ar');
  });

  it('a passkey sign-in stores it with the accepted use, never with a refused one', async () => {
    const s = await shop('ar');
    await s.signUp('mona@x.test', { language: 'en' });
    const userId = (await s.sql('SELECT id FROM _cauth_users'))[0]!.id as string;
    const c = new CustomerAuthClient(s.id);
    await s.sql(
      `INSERT INTO _cauth_passkeys (id, user_id, credential_id, public_key, counter, device_type, rp_id, name, created_at) VALUES ('pk', ?, 'cred', 'k', 5, 'singleDevice', 'x.test', 'Phone', 1)`,
      userId
    );
    const touch = (counter: number, language?: string) =>
      c.call<{ touched: boolean }>('passkeyTouch', {
        id: 'pk',
        userId,
        counter,
        backedUp: false,
        language,
      });
    expect(await touch(5, 'ar')).toEqual({ touched: false });
    expect(await s.stored('mona@x.test')).toBe('en');
    expect(await touch(6, 'fr')).toEqual({ touched: true });
    expect(await s.stored('mona@x.test')).toBe('en');
    expect(await touch(7, 'ar')).toEqual({ touched: true });
    expect(await s.stored('mona@x.test')).toBe('ar');
  });
});
