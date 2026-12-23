/**
 * P1 after #1499, the other two login-type answers: POST /auth/mfa/verify and POST /auth/passkeys/authenticate/finish.
 * On every storefront host type (custom domain, <slug>.ebda.app, <slug>.myebda.com) and `Origin: null` the cookies are set and the
 * body carries no accessToken / refreshToken; with no Origin (non-browser client) the answer is unchanged.
 * POST /auth/login is covered in storefront-login-no-body-tokens.test.ts (it needs the real auth.routes; here it is mocked).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express, { type Response } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { JWT_ISSUERS_ACCEPTED, JWT_MFA_AUDIENCES_ACCEPTED } from '@ebda/shared';

const h = vi.hoisted(() => ({
  issue: vi.fn(),
  finish: vi.fn(),
}));

const SESSION = {
  user: { id: 'u1', email: 'a@b.co', storeId: 's1', role: 'customer' },
  accessToken: 'ACCESS-JWT',
  refreshToken: 'REFRESH-JWT',
};

vi.mock('@ebda/database', () => ({
  withUser: async () => ({ id: 'u1', mfaSecret: 'enc', mfaBackupCodes: [] }),
}));
vi.mock('@api/middleware/auth', () => {
  const pass = (_q: unknown, _r: unknown, next: () => void) => next();
  return {
    authenticate: pass,
    rejectAdminOnMerchantOrigin: pass,
    rejectIdentityManaged: pass,
    rejectImpersonated: pass,
  };
});
vi.mock('@api/middleware/security', async () => {
  const pass = (_q: unknown, _r: unknown, next: () => void) => next();
  return {
    ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

    authLimiter: pass,
    authIpFailureLimiter: pass,
    passkeyBeginLimiter: pass,
    passkeyFinishLimiter: pass,
    passkeyStepUpLimiter: pass,
    writeLimiter: pass,
    auditLog: vi.fn(),
    generateCsrfToken: vi.fn(async () => 'csrf-1'),
  };
});
vi.mock('@api/lib/customer-auth', () => ({ customerAuthRoute: async () => ({ kind: 'pg' }) }));
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => false }));
vi.mock('@api/services/mfa.service', () => ({ MfaService: { verifyCode: () => true } }));
vi.mock('@api/services/encryption.service', () => ({ encryption: { decrypt: () => 'secret' } }));
vi.mock('@api/services/auth.service', () => ({
  AuthService: { issueSessionFor: (...a: unknown[]) => h.issue(...a) },
}));
vi.mock('@api/services/passkey.service', () => ({
  PasskeyService: {
    finishAuthentication: (...a: unknown[]) => h.finish(...a),
    markStepUp: vi.fn(),
  },
  assertPasskeyOrigin: vi.fn(),
}));
vi.mock('@api/routes/auth.routes', () => ({
  pageLanguage: () => 'en',
  // the real one sets both HttpOnly cookies; the same shape here so the cookie half is asserted too
  setSessionCookies: (res: Response, a: string, r: string) => {
    res.cookie('token', a, { httpOnly: true });
    res.cookie('refresh_token', r, { httpOnly: true });
  },
}));
vi.mock('@api/services/redis.service', () => ({
  redis: { getMfaAttempts: async () => 0, incrementMfaAttempt: async () => 1 },
}));
vi.mock('@api/config', () => ({ config: { jwtSecret: 'unit-test-secret' } }));

import mfaRoutes from '@api/routes/mfa.routes';
import passkeyRoutes from '@api/routes/passkey.routes';
import { errorHandler } from '@api/middleware/error-handler';

const app = express();
app.use(express.json());
app.use('/auth/mfa', mfaRoutes);
app.use('/auth/passkeys', passkeyRoutes);
app.use(errorHandler as never);

const STORE_ORIGINS = [
  'https://ameliaaurum.com', // custom domain
  'https://amelia.ebda.app', // <slug>.ebda.app
  'https://amelia.myebda.com', // <slug>.myebda.com
  'null',
];

const challenge = () =>
  jwt.sign({ userId: 'u1', purpose: 'mfa', jti: 'j1' }, 'unit-test-secret', {
    algorithm: 'HS256',
    issuer: JWT_ISSUERS_ACCEPTED[0],
    audience: JWT_MFA_AUDIENCES_ACCEPTED[0],
  });

const assertion = {
  response: {
    id: 'cred',
    rawId: 'cred',
    type: 'public-key',
    clientExtensionResults: {},
    response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' },
  },
};

function cookiesOf(res: request.Response): string {
  return ((res.headers['set-cookie'] as unknown as string[]) ?? []).join('\n');
}

beforeEach(() => {
  h.issue.mockReset().mockResolvedValue(SESSION);
  h.finish.mockReset().mockResolvedValue({ user: SESSION.user, credentialRowId: 'c1' });
});

describe('POST /auth/mfa/verify', () => {
  it.each(STORE_ORIGINS)('Origin %s: cookies set, no token in the JSON', async origin => {
    const res = await request(app)
      .post('/auth/mfa/verify')
      .set('Origin', origin)
      .send({ challengeToken: challenge(), code: '123456' });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual(SESSION.user);
    expect(res.body.data).not.toHaveProperty('accessToken');
    expect(res.body.data).not.toHaveProperty('refreshToken');
    expect(res.text).not.toMatch(/JWT/);
    expect(cookiesOf(res)).toMatch(/token=ACCESS-JWT[^]*refresh_token=REFRESH-JWT/);
  });

  it('no Origin (mobile / server client): unchanged', async () => {
    const res = await request(app)
      .post('/auth/mfa/verify')
      .send({ challengeToken: challenge(), code: '123456' });
    expect(res.body.data.accessToken).toBe('ACCESS-JWT');
    expect(res.body.data.refreshToken).toBe('REFRESH-JWT');
  });
});

describe('POST /auth/passkeys/authenticate/finish', () => {
  it.each(STORE_ORIGINS)(
    'Origin %s: cookies set, user + csrfToken kept, no token in the JSON',
    async origin => {
      const res = await request(app)
        .post('/auth/passkeys/authenticate/finish')
        .set('Origin', origin)
        .set('X-Session-ID', 'sess-1')
        .send(assertion);
      expect(res.status).toBe(200);
      expect(res.body.data.user).toEqual(SESSION.user);
      expect(res.body.data.csrfToken).toBe('csrf-1');
      expect(res.body.data).not.toHaveProperty('accessToken');
      expect(res.body.data).not.toHaveProperty('refreshToken');
      expect(cookiesOf(res)).toMatch(/token=ACCESS-JWT[^]*refresh_token=REFRESH-JWT/);
    }
  );

  it('a script-settable header does not bring tokens back on a storefront Origin', async () => {
    const res = await request(app)
      .post('/auth/passkeys/authenticate/finish')
      .set('Origin', 'https://ameliaaurum.com')
      .set('X-Ebda-Native-Client', '1')
      .send(assertion);
    expect(res.body.data).not.toHaveProperty('accessToken');
    expect(res.body.data).not.toHaveProperty('refreshToken');
  });

  it('no Origin (mobile / server client): unchanged', async () => {
    const res = await request(app).post('/auth/passkeys/authenticate/finish').send(assertion);
    expect(res.body.data.accessToken).toBe('ACCESS-JWT');
    expect(res.body.data.refreshToken).toBe('REFRESH-JWT');
  });
});
