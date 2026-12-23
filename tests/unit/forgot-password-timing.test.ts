/**
 * Register row 765: POST /auth/forgot-password answers the same body for every address, but the found-account path used to AWAIT an
 * audit-log write first, so response time revealed whether an account exists. The audit now runs after the response (cfWaitUntil).
 * Here the audit write NEVER finishes: the answer must still arrive, and the found and not-found paths must answer alike.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  found: null as null | { userId: string },
  auditCalls: [] as unknown[],
  auditHangs: true,
  pass: (_q: unknown, _s: unknown, n: () => void) => n(),
}));

vi.mock('@api/services/auth.service', () => ({
  AuthService: { requestPasswordReset: async () => h.found, resendVerificationEmail: vi.fn() },
  GENERIC_RESEND_VERIFICATION_RESULT: { success: true, message: 'x' },
}));
vi.mock('@ebda/database', () => ({ prisma: { user: { findFirst: vi.fn() } } }));
vi.mock('@api/middleware/security', async () => {
  const pass = h.pass;
  return {
    ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

    exportLimiter: pass,
    adminReadLimiter: pass,
    authLimiter: pass,
    authIpFailureLimiter: pass,
    authIpAllLimiter: pass,
    refreshLimiter: pass,
    refreshIpLimiter: pass,
    resetEmailLimiter: pass,
    authEmailAddressLimiter: pass,
    verifyEmailLimiter: pass,
    auditLog: (a: unknown) => {
      h.auditCalls.push(a);
      return h.auditHangs ? new Promise(() => undefined) : Promise.resolve();
    },
    generateCsrfToken: vi.fn(() => 'csrf'),
  };
});
vi.mock('@api/middleware/auth', () => {
  const pass = h.pass;
  return {
    authenticate: pass,
    rejectImpersonated: pass,
    rejectIdentityManaged: pass,
    authenticateAccounts: vi.fn(),
    rejectAdminOnMerchantOrigin: pass,
  };
});
vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), getClient: vi.fn(() => null) },
}));
vi.mock('@api/utils/store-helpers', () => ({ resolvePublicStoreId: async () => undefined }));
vi.mock('@api/lib/cors-cache', () => ({ isPlatformOrigin: vi.fn(() => true) }));
vi.mock('@api/services/plan-limit.service', () => ({ assertNotDemoStore: vi.fn(async () => {}) }));

import authRoutes from '@api/routes/auth.routes';

function handler() {
  const layers = (authRoutes as unknown as { stack: any[] }).stack;
  const layer = layers.find(l => l.route?.path === '/forgot-password' && l.route.methods.post);
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle as (q: unknown, s: unknown, n: () => void) => Promise<void>;
}
function run(email: string) {
  const rec: { status: number; body: unknown } = { status: 200, body: undefined };
  const res = {
    json: (b: unknown) => ((rec.body = b), res),
    status: (s: number) => ((rec.status = s), res),
  };
  const done = handler()({ body: { email }, headers: {}, ip: '1.2.3.4' }, res, vi.fn());
  return { done, rec };
}
const settles = (p: Promise<unknown>, ms = 300) =>
  Promise.race([p.then(() => true), new Promise<boolean>(r => setTimeout(() => r(false), ms))]);

describe('POST /auth/forgot-password: no awaited write on the found-account path', () => {
  beforeEach(() => {
    // this file is about the audit write, not the response floor (tests/unit/forgot-password-min-time.test.ts)
    process.env.FORGOT_PASSWORD_MIN_MS = '0';
    h.auditCalls.length = 0;
    h.auditHangs = true;
  });

  it('answers although the audit write never completes (the found path no longer waits for it)', async () => {
    h.found = { userId: 'u1' };
    const { done, rec } = run('real@example.test');
    expect(await settles(done)).toBe(true);
    expect(rec.status).toBe(200);
    expect(h.auditCalls).toHaveLength(1); // still written, just not awaited
  });

  it('found and not-found answer with the identical body and both settle with the audit write hanging', async () => {
    h.found = { userId: 'u1' };
    const a = run('real@example.test');
    expect(await settles(a.done)).toBe(true);
    h.found = null;
    const b = run('nobody@example.test');
    expect(await settles(b.done)).toBe(true);
    expect(a.rec).toEqual(b.rec);
    expect(h.auditCalls).toHaveLength(1); // only the found address leaves a row
  });

  it('a failing audit write is swallowed: the answer is still the generic 200', async () => {
    h.found = { userId: 'u1' };
    h.auditHangs = false;
    const { done, rec } = run('real@example.test');
    await done;
    expect(rec.status).toBe(200);
  });
});
