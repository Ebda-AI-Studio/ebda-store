/**
 * Register row 765 (second part): POST /auth/forgot-password holds its generic answer until a fixed floor since the request
 * entered the route chain, so a found account and an unknown address cannot be told apart by server time.
 * Control + mutation: with the floor off the found path is visibly slower; removing `holdUntilMinimum` from the handler turns the
 * floor test red.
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
vi.mock('@api/middleware/security', () => {
  const pass = h.pass;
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

/** The route's own chain minus the (mocked) limiters: the clock middleware first, then the handler, exactly as mounted. */
function chain() {
  const layers = (authRoutes as unknown as { stack: any[] }).stack;
  const layer = layers.find(l => l.route?.path === '/forgot-password' && l.route.methods.post);
  const stack = layer.route.stack as Array<{ handle: (...a: any[]) => any }>;
  return { clock: stack[0]!.handle, handler: stack[stack.length - 1]!.handle };
}
async function serverMs(email: string): Promise<number> {
  const { clock, handler } = chain();
  const res: any = { locals: {}, json: () => res, status: () => res };
  const t0 = performance.now();
  await new Promise<void>(r => clock({ body: {} }, res, r));
  await handler({ body: { email }, headers: {}, ip: '1.2.3.4' }, res, vi.fn());
  return performance.now() - t0;
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
async function sample(found: boolean, n = 10) {
  h.found = found ? { userId: 'u1' } : null;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(await serverMs(`probe${i}@example.test`));
  return out;
}

describe('POST /auth/forgot-password: a fixed minimum response time (register row 765)', () => {
  const prev = process.env.FORGOT_PASSWORD_MIN_MS;
  beforeEach(() => {
    h.auditCalls.length = 0;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.FORGOT_PASSWORD_MIN_MS;
    else process.env.FORGOT_PASSWORD_MIN_MS = prev;
  });

  it('control: with the floor off, a found account answers visibly slower than an unknown one (the oracle exists)', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '0';
    const found = median(await sample(true));
    const unknown = median(await sample(false));
    console.log(
      `[row 765] floor OFF: median found ${found.toFixed(0)} ms, unknown ${unknown.toFixed(0)} ms`
    );
    expect(found - unknown).toBeGreaterThan(80);
  });

  it('with the floor on, found and unknown answer alike: no sample is below the floor and the medians match', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '200';
    const found = await sample(true);
    const unknown = await sample(false);
    console.log(
      `[row 765] floor 200: median found ${median(found).toFixed(0)} ms, unknown ${median(unknown).toFixed(0)} ms, ` +
        `min found ${Math.min(...found).toFixed(0)}, min unknown ${Math.min(...unknown).toFixed(0)}`
    );
    expect(Math.min(...found, ...unknown)).toBeGreaterThanOrEqual(195);
    expect(Math.abs(median(found) - median(unknown))).toBeLessThan(25);
  });

  it('work slower than the floor is not cut short (the floor only adds the remainder)', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '60';
    h.foundMs = 150;
    const found = median(await sample(true, 3));
    h.foundMs = 120;
    expect(found).toBeGreaterThanOrEqual(145);
  });

  it('a limiter 429 is held to the same floor as the generic answer', async () => {
    process.env.FORGOT_PASSWORD_MIN_MS = '200';
    const { clock } = chain();
    const sent: Array<{ at: number; status: number }> = [];
    const res: any = { locals: {}, statusCode: 200 };
    res.status = (s: number) => ((res.statusCode = s), res);
    res.send = () => (sent.push({ at: performance.now(), status: res.statusCode }), res);
    res.json = res.send;
    const t0 = performance.now();
    await new Promise<void>(r => clock({ body: {} }, res, r));
    res.status(429).send('Too many requests'); // what a limiter does, immediately
    expect(sent).toHaveLength(0); // held, not sent yet
    await new Promise(r => setTimeout(r, 260));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.at - t0).toBeGreaterThanOrEqual(195);
  });
});
