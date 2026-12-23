/**
 * /auth/me and /auth/session say when the session holds the platform admin's second-step grant (Ruling ID-15). The admin app
 * cannot read it from `role`: the profile says super_admin with or without the grant, so it sent a fully signed-in platform
 * admin to the "sign in again with two-step verification" page each time.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  // what the TOKEN is worth: super_admin only with the `pa` claim (accountsUser)
  sessionRole: 'super_admin',
  // what the PROFILE row says
  profileRole: 'super_admin',
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  withUser: vi.fn(),
  withStore: vi.fn(),
  runInTenantContext: vi.fn(),
}));
vi.mock('@api/middleware/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/middleware/auth')>();
  return {
    ...actual,
    authenticate: (req: any, _res: any, next: any) => {
      req.user = { userId: 'u-1', role: h.sessionRole };
      next();
    },
    authenticateAccounts: vi.fn(async () => ({
      user: { userId: 'u-1', role: h.sessionRole },
      claims: { sub: 'u-1', exp: 2_000_000_000 },
    })),
    rejectAdminOnMerchantOrigin: (_q: any, _s: any, n: any) => n(),
    rejectImpersonated: (_q: any, _s: any, n: any) => n(),
  };
});
vi.mock('@api/lib/accounts-token', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/lib/accounts-token')>();
  return { ...actual, isAccountsToken: () => true };
});
vi.mock('@api/services/identity-shadow', () => ({ reconcileShadowUser: vi.fn() }));
vi.mock('@api/lib/customer-auth', () => ({
  customerAuthRoute: vi.fn(async () => ({ kind: 'pg' })),
}));
vi.mock('@api/lib/wa/consent', () => ({ revokeForAccount: vi.fn() }));
vi.mock('@api/services/auth.service', () => ({
  AuthService: { getProfile: vi.fn(async () => ({ id: 'u-1', role: h.profileRole })) },
  GENERIC_RESEND_VERIFICATION_RESULT: { success: true, message: '' },
}));
vi.mock('@api/middleware/security', () => {
  const pass = (_q: any, _s: any, n: any) => n();
  return {
    exportLimiter: pass,
    adminReadLimiter: pass,
    authLimiter: pass,
    authIpFailureLimiter: pass,
    authIpAllLimiter: pass,
    refreshLimiter: pass,
    refreshIpLimiter: pass,
    resetEmailLimiter: pass,
    authEmailAddressLimiter: pass,
    writeLimiter: pass,
    verifyEmailLimiter: pass,
    auditLog: vi.fn(),
    generateCsrfToken: vi.fn(() => 'csrf'),
  };
});
vi.mock('@api/lib/cors-cache', () => ({ isPlatformOrigin: vi.fn(() => true) }));
vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), getClient: vi.fn(() => null) },
}));

let app: Express;
beforeAll(async () => {
  const { default: authRoutes } = await import('@api/routes/auth.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use(express.json());
  app.use('/api/v1/auth', authRoutes);
  app.use(errorHandler);
});

const ASKS = [
  ['GET /auth/me', () => request(app).get('/api/v1/auth/me')],
  [
    'POST /auth/session',
    () => request(app).post('/api/v1/auth/session').set('Authorization', 'Bearer t'),
  ],
] as const;

describe.each(ASKS)('%s', (_name, ask) => {
  beforeEach(() => {
    h.profileRole = 'super_admin';
    h.sessionRole = 'super_admin';
  });

  it('says so when the session holds the grant', async () => {
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.body.data.user.platformAdmin).toBe(true);
  });

  it('says nothing without the grant, though the profile role is super_admin', async () => {
    h.sessionRole = 'store_admin';
    const res = await ask();
    expect(res.body.data.user.role).toBe('super_admin');
    expect(res.body.data.user).not.toHaveProperty('platformAdmin');
  });

  it('a merchant answer is unchanged', async () => {
    h.sessionRole = 'store_admin';
    h.profileRole = 'store_admin';
    const res = await ask();
    expect(res.body.data.user).toEqual({ id: 'u-1', role: 'store_admin' });
  });
});
