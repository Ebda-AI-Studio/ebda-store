/**
 * Register row 765 (second part): POST /auth/forgot-password holds its generic answer until a fixed floor since the request
 * entered the route chain, so a found account and an unknown address cannot be told apart by server time. Fake timers: every
 * duration is exact, no wall-clock jitter. Removing `forgotPasswordClock.hold` from the handler turns the floor test red; the
 * workerd twin is apps/api/workers-test/forgot-password-floor.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  found: null as null | { userId: string },
  auditCalls: [] as unknown[],
  auditHangs: false,
  foundMs: 120,
  unknownMs: 5,
  pass: (_q: unknown, _s: unknown, n: () => void) => n(),
}));

vi.mock('@api/services/auth.service', () => ({
  AuthService: {
    requestPasswordReset: async () => {
      await new Promise(r => setTimeout(r, h.found ? h.foundMs : h.unknownMs));
      return h.found;
    },
    resendVerificationEmail: vi.fn(),
  },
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

function chain() {
  const layers = (authRoutes as unknown as { stack: any[] }).stack;
  const layer = layers.find(l => l.route?.path === '/forgot-password' && l.route.methods.post);
  const stack = layer.route.stack as Array<{ handle: any }>;
  return { stack, clock: stack[0]!.handle, handler: stack[stack.length - 1]!.handle };
}

/** Server time of one request through the clock middleware and the handler, on the fake clock. */
async function serverMs(found: boolean): Promise<number> {
  h.found = found ? { userId: 'u1' } : null;
  const { clock, handler } = chain();
  const res: any = { locals: {}, json: () => res, status: () => res };
  const t0 = Date.now();
  let end = -1;
  const done = (async () => {
    await new Promise<void>(r => clock({ body: {}, path: '/forgot-password' }, res, r));
    await handler(
      { body: { email: 'probe@example.test' }, headers: {}, ip: '1.2.3.4' },
      res,
      vi.fn()
    );
    end = Date.now();
  })();
  await vi.advanceTimersByTimeAsync(5000);
  await done;
  return end - t0;
}

describe('POST /auth/forgot-password: a fixed minimum response time (register row 765)', () => {
  const prev = process.env.FORGOT_PASSWORD_MIN_MS;
  beforeEach(() => {
    vi.useFakeTimers();
    h.auditCalls.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    h.foundMs = 120;
    if (prev === undefined) delete process.env.FORGOT_PASSWORD_MIN_MS;
    else process.env.FORGOT_PASSWORD_MIN_MS = prev;
  });

  it('the response clock is the FIRST middleware of the route (reordering it would silently shorten the floor)', () => {
    const { stack } = chain();
    expect(stack[0]!.handle.isResponseClock).toBe(true);
    expect(stack.slice(1).some(l => l.handle.isResponseClock)).toBe(false);
  });

  it('control: with the floor off a found account answers visibly slower than an unknown one (the oracle exists)', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '0';
    expect(await serverMs(true)).toBe(120);
    expect(await serverMs(false)).toBe(5);
  });

  it('with the floor on, found and unknown answer at exactly the floor', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '200';
    expect(await serverMs(true)).toBe(200);
    expect(await serverMs(false)).toBe(200);
  });

  it('work slower than the floor is not cut short (the floor only adds the remainder)', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '60';
    h.foundMs = 150;
    expect(await serverMs(true)).toBe(150);
  });
});
