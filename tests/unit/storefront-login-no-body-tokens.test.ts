/**
 * P1 after #1499: a shopper's session is the HttpOnly cookies; the login-type answers must not ALSO carry accessToken / refreshToken
 * in JSON that page script can read. One helper (`sessionAnswerData`, lib/relay-migration.ts) decides, by the `Origin` header only:
 * any Origin (custom domain, <slug>.ebda.app, <slug>.myebda.com, the platform web origin, `null`) = no tokens; no Origin at all
 * (a non-browser client) = unchanged.
 *
 * This file: the helper, POST /auth/login on the real route, the register / verify-email / social answers (they mint no pair),
 * the old-bundle sentinel on /auth/refresh and /auth/logout, and a per-route pin that mfa + passkey call the helper.
 * mfa + passkey answers are driven in storefront-session-answers-mfa-passkey.test.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  login: vi.fn(),
  refreshTokens: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('@api/services/auth.service', () => ({
  AuthService: {
    login: (...a: unknown[]) => h.login(...a),
    refreshTokens: (...a: unknown[]) => h.refreshTokens(...a),
    logout: (...a: unknown[]) => h.logout(...a),
  },
  GENERIC_RESEND_VERIFICATION_RESULT: { success: true, message: 'x' },
  eraseNeedsCrmReview: vi.fn(),
}));
vi.mock('@ebda/database', () => ({ prisma: {} }));
vi.mock('@api/utils/store-helpers', () => ({ resolvePublicStoreId: async () => undefined }));
vi.mock('@api/middleware/security', async () => {
  const pass = (_q: unknown, _s: unknown, next: () => void) => next();
  return {
    ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

    exportLimiter: pass,
    adminReadLimiter: pass,
    authLimiter: pass,
    authIpFailureLimiter: pass,
    authIpAllLimiter: pass,
    verifyEmailLimiter: pass,
    refreshLimiter: pass,
    refreshIpLimiter: pass,
    resetEmailLimiter: pass,
    authEmailAddressLimiter: pass,
    auditLog: vi.fn(),
    generateCsrfToken: vi.fn(async () => 'csrf-1'),
    verifyRefreshJwt: vi.fn(() => ({ sub: 'u1' })),
  };
});
vi.mock('@api/middleware/auth', () => {
  const pass = (_q: unknown, _s: unknown, next: () => void) => next();
  return {
    authenticate: pass,
    rejectImpersonated: pass,
    rejectIdentityManaged: pass,
    rejectAdminOnMerchantOrigin: pass,
    authenticateAccounts: vi.fn(),
  };
});
vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), getClient: vi.fn(() => null) },
}));
vi.mock('@api/lib/cors-cache', () => ({ isPlatformOrigin: vi.fn(() => true) }));

import authRoutes from '@api/routes/auth.routes';
import { errorHandler } from '@api/middleware/error-handler';
import { presentedBodyToken, sessionAnswerData } from '@api/lib/relay-migration';

const ROOT = join(__dirname, '../..');
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const raw = req.headers.cookie ?? '';
  (req as unknown as { cookies: Record<string, string> }).cookies = Object.fromEntries(
    raw
      .split(';')
      .map(c => c.trim().split('='))
      .filter(p => p[0])
      .map(([k, v]) => [k, v ?? ''])
  );
  next();
});
app.use('/auth', authRoutes);
app.use(errorHandler as never);

const SESSION = {
  user: { id: 'u1', email: 'a@b.co', storeId: 's1', role: 'customer' },
  accessToken: 'ACCESS-JWT',
  refreshToken: 'REFRESH-JWT',
};

// Every storefront host type, plus the platform web origin and the opaque origin a sandboxed frame sends.
const STORE_ORIGINS = [
  'https://ameliaaurum.com', // custom domain
  'https://amelia.ebda.app', // <slug>.ebda.app
  'https://amelia.myebda.com', // <slug>.myebda.com
  'https://ebda.app', // platform web origin (the Store page itself)
  'null', // sandboxed iframe / privacy-stripped
];

beforeEach(() => {
  h.login.mockReset().mockResolvedValue(SESSION);
  h.refreshTokens.mockReset().mockResolvedValue({ accessToken: 'NEW-A', refreshToken: 'NEW-R' });
  h.logout.mockReset().mockResolvedValue(undefined);
});

describe('sessionAnswerData: the one helper', () => {
  it.each(STORE_ORIGINS)('Origin %s: both token keys dropped, user + csrfToken kept', origin => {
    const data = sessionAnswerData(SESSION, { origin, csrfToken: 'c' });
    expect(data).toEqual({ user: SESSION.user, csrfToken: 'c' });
    expect(JSON.stringify(data)).not.toContain('JWT');
  });

  it('an empty Origin header is still an Origin (not "no Origin")', () => {
    expect(sessionAnswerData(SESSION, { origin: '' })).not.toHaveProperty('accessToken');
  });

  it('no Origin at all (non-browser client): the answer is unchanged, and no csrfToken key appears when none was minted', () => {
    expect(sessionAnswerData(SESSION, { origin: undefined, csrfToken: 'c' })).toEqual({
      ...SESSION,
      csrfToken: 'c',
    });
    expect(sessionAnswerData(SESSION, { origin: undefined })).toEqual(SESSION);
  });
});

describe('POST /auth/login on every storefront host type', () => {
  it.each(STORE_ORIGINS)('Origin %s: cookies set, no token in the JSON', async origin => {
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', origin)
      .set('X-Session-ID', 'sess-1')
      .send({ email: 'a@b.co', password: 'pw' });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual(SESSION.user);
    expect(res.body.data.csrfToken).toBe('csrf-1');
    expect(res.body.data).not.toHaveProperty('accessToken');
    expect(res.body.data).not.toHaveProperty('refreshToken');
    expect(res.text).not.toContain('ACCESS-JWT');
    expect(res.text).not.toContain('REFRESH-JWT');
    const cookies = (res.headers['set-cookie'] as unknown as string[]).join('\n');
    expect(cookies).toMatch(/token=ACCESS-JWT/);
    expect(cookies).toMatch(/refresh_token=REFRESH-JWT/);
    expect(cookies).toMatch(/HttpOnly/i);
  });

  it('a header script can set does not bring tokens back on a storefront Origin', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', 'https://ameliaaurum.com')
      .set('X-Ebda-Native-Client', '1')
      .set('X-Client', 'ios')
      .send({ email: 'a@b.co', password: 'pw' });
    expect(res.body.data).not.toHaveProperty('accessToken');
    expect(res.body.data).not.toHaveProperty('refreshToken');
  });

  it('no Origin (mobile / server client): the pair is still in the body, cookies still set', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('X-Session-ID', 'sess-1')
      .send({ email: 'a@b.co', password: 'pw' });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBe('ACCESS-JWT');
    expect(res.body.data.refreshToken).toBe('REFRESH-JWT');
    expect(res.body.data.csrfToken).toBe('csrf-1');
    expect((res.headers['set-cookie'] as unknown as string[]).length).toBeGreaterThanOrEqual(2);
  });

  it('the MFA challenge answer (no session yet) is untouched', async () => {
    h.login.mockResolvedValue({ mfaRequired: true, challengeToken: 'CH' });
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', 'https://ameliaaurum.com')
      .send({ email: 'a@b.co', password: 'pw' });
    expect(res.body.data).toEqual({ mfaRequired: true, challengeToken: 'CH' });
  });
});

describe('register, verify-email and social sign-in mint no pair (pinned so a future change cannot add one unnoticed)', () => {
  it('POST /auth/register answers { emailVerificationSent } and no token, and sets no cookie', async () => {
    const mod = await import('@api/services/auth.service');
    (mod.AuthService as unknown as Record<string, unknown>).register = vi
      .fn()
      .mockResolvedValue({ emailVerificationSent: true });
    const res = await request(app)
      .post('/auth/register')
      .set('Origin', 'https://amelia.myebda.com')
      .send({
        email: 'new@b.co',
        password: 'Passw0rd!long',
        firstName: 'A',
        lastName: 'B',
      });
    expect(JSON.stringify(res.body)).not.toMatch(/accessToken|refreshToken/);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('POST /auth/verify-email returns the service result with no token and sets no cookie', async () => {
    const mod = await import('@api/services/auth.service');
    (mod.AuthService as unknown as Record<string, unknown>).verifyEmail = vi
      .fn()
      .mockResolvedValue({ success: true, message: 'ok' });
    const res = await request(app)
      .post('/auth/verify-email')
      .set('Origin', 'https://ameliaaurum.com')
      .send({ token: 'abc' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/accessToken|refreshToken/);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('no route file outside login, mfa/verify and passkey finish mints a session (scans the whole routes folder, so a new route fails here)', () => {
    const dir = join(ROOT, 'apps/api/src/routes');
    const allowed = new Set(['auth.routes.ts', 'mfa.routes.ts', 'passkey.routes.ts']);
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f =>
      /\.ts$/.test(f)
    );
    expect(files.length).toBeGreaterThan(50);
    const minters: string[] = [];
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      // setting the session cookies, or minting a session pair through the auth service, is what makes a route a sign-in
      if (/setSessionCookies\(res|\.issueSessionFor\(|AuthService\.login\(/.test(src))
        minters.push(f);
    }
    expect(minters.sort()).toEqual([...allowed].sort());
    for (const f of allowed) {
      const src = readFileSync(join(dir, f), 'utf8');
      // login + mfa verify + passkey finish answer through the helper, once each; /refresh answers through refreshAnswerData
      expect((src.match(/sessionAnswerData\(/g) ?? []).length, f).toBe(1);
    }
  });
});

describe('old bundle skew: the iOS bundle from before #1499 posts the literal "undefined" as its refresh token', () => {
  it('presentedBodyToken reads "undefined" and "null" as no token and leaves everything else alone', () => {
    expect(presentedBodyToken('undefined')).toBeUndefined();
    expect(presentedBodyToken('null')).toBeUndefined();
    expect(presentedBodyToken(undefined)).toBeUndefined();
    expect(presentedBodyToken('real.jwt.value')).toBe('real.jwt.value');
  });

  it('POST /auth/refresh with body "undefined" + the live cookie rotates the COOKIE session and answers no token', async () => {
    const res = await request(app)
      .post('/auth/refresh')
      .set('Origin', 'https://ameliaaurum.com')
      .set('Cookie', 'refresh_token=COOKIE-RT')
      .send({ refreshToken: 'undefined' });
    expect(res.status).toBe(200);
    expect(h.refreshTokens).toHaveBeenCalledWith('COOKIE-RT');
    expect(res.body.data.refreshed).toBe(true);
    expect(res.body.data).not.toHaveProperty('refreshToken');
    expect(res.body.data).not.toHaveProperty('accessToken');
    // both the pre-#1499 and the current bundle drop their stored copy on this flag, so the string does not outlive the rule
    expect(res.body.data.staleRefreshToken).toBe(true);
  });

  it('an ordinary cookie-only refresh (no body token) does not carry staleRefreshToken', async () => {
    const res = await request(app)
      .post('/auth/refresh')
      .set('Origin', 'https://ameliaaurum.com')
      .set('Cookie', 'refresh_token=COOKIE-RT')
      .send({});
    expect(res.body.data.refreshed).toBe(true);
    expect(res.body.data).not.toHaveProperty('staleRefreshToken');
  });

  it('POST /auth/logout with body "undefined" revokes the cookie token, not the literal', async () => {
    await request(app)
      .post('/auth/logout')
      .set('Origin', 'https://ameliaaurum.com')
      .set('Cookie', 'refresh_token=COOKIE-RT')
      .send({ refreshToken: 'undefined' });
    expect(h.logout).toHaveBeenCalledWith('COOKIE-RT');
  });
});

describe('per-route pin: the three login-type routes answer through the helper', () => {
  it.each([
    ['apps/api/src/routes/auth.routes.ts'],
    ['apps/api/src/routes/mfa.routes.ts'],
    ['apps/api/src/routes/passkey.routes.ts'],
  ])('%s imports and calls sessionAnswerData with the request Origin', f => {
    const src = readFileSync(join(ROOT, f), 'utf8');
    expect(src).toMatch(/sessionAnswerData\(\w+, \{[^}]*origin: req\.headers\.origin/);
  });

  it('admin / orders do not read a login answer body (they only read and remove leftover localStorage keys)', () => {
    for (const f of ['apps/admin/src/lib/api.ts', 'apps/orders/src/lib/api.ts']) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      expect(src, f).not.toMatch(/data\??\.(accessToken|refreshToken)/);
    }
  });
});
