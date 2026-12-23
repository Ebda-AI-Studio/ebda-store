/**
 * G12 follow-up (PR 849 review): the shared phone rule must never turn an UNCHANGED old value into a refused write.
 *  - PUT /auth/me: a name-only edit that sends back a legacy phone is a 200; a CHANGED bad phone is a 400 on `phone`.
 *  - PUT /addresses/:id: a saved address with a legacy phone edited by its street is a 200 and the phone is untouched;
 *    a changed messy-but-valid phone is stored normalised; a blank clears it to null (never '').
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const STORE = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
  updateProfile: vi.fn(),
  getProfile: vi.fn(),
  addrFind: vi.fn(),
  addrUpdate: vi.fn(),
  /** The step-up store's answer: the user id = confirmed in the last five minutes, null = not (SHOPPER-PHONE-PROOF-1). */
  proof: vi.fn(),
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
      req.user = { userId: 'cust-1', role: 'customer', storeId: STORE };
      req.tokenJti = 'session-1';
      next();
    },
    rejectAdminOnMerchantOrigin: (_q: any, _s: any, n: any) => n(),
    rejectImpersonated: (_q: any, _s: any, n: any) => n(),
  };
});
vi.mock('@api/middleware/tenant-context', () => ({
  userContext: () => (_q: any, _s: any, n: any) => n(),
  tenantContext: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeWriter: vi.fn(async () => ({ address: { findUnique: h.addrFind } })),
  storeDb: vi.fn(),
}));
// The write itself is one operation of the store's own database (workers-do/address-one-default.test.ts); here only what it is given.
vi.mock('@api/lib/address-book', () => ({
  createAddress: vi.fn(),
  removeAddress: vi.fn(),
  updateAddress: (_store: string, _user: string, _id: string, data: unknown) =>
    h.addrUpdate({ data }),
}));
vi.mock('@api/lib/customer-auth', () => ({
  customerAuthRoute: vi.fn(async () => ({ kind: 'pg' })),
}));
vi.mock('@api/lib/wa/consent', () => ({ revokeForAccount: vi.fn() }));
vi.mock('@api/services/auth.service', () => ({
  AuthService: {
    updateProfile: (...a: unknown[]) => h.updateProfile(...a),
    getProfile: (...a: unknown[]) => h.getProfile(...a),
  },
  GENERIC_RESEND_VERIFICATION_RESULT: { success: true, message: '' },
}));
vi.mock('@api/middleware/security', async importOriginal => {
  // spread the real module so a limiter main adds later (adminReadLimiter ...) never breaks this file at import
  const actual = await importOriginal<typeof import('@api/middleware/security')>();
  const pass = (_q: any, _s: any, n: any) => n();
  return {
    ...actual,
    authLimiter: pass,
    authIpFailureLimiter: pass,
    authIpAllLimiter: pass,
    refreshLimiter: pass,
    refreshIpLimiter: pass,
    resetEmailLimiter: pass,
    authEmailAddressLimiter: pass,
    writeLimiter: pass,
    adminReadLimiter: pass,
    verifyEmailLimiter: pass,
    auditLog: vi.fn(),
    generateCsrfToken: vi.fn(() => 'csrf'),
  };
});
vi.mock('@api/lib/cors-cache', () => ({ isPlatformOrigin: vi.fn(() => true) }));
vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), getClient: () => ({ get: h.proof }) },
}));

let app: Express;
beforeAll(async () => {
  const { default: authRoutes } = await import('@api/routes/auth.routes');
  const { default: addressRoutes } = await import('@api/routes/address.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use(express.json());
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/addresses', addressRoutes);
  app.use(errorHandler);
});

const LEGACY = 'call after 5pm';
beforeEach(() => {
  vi.clearAllMocks();
  h.proof.mockResolvedValue(null);
  h.updateProfile.mockResolvedValue({ id: 'cust-1' });
  h.getProfile.mockResolvedValue({ id: 'cust-1', phone: LEGACY });
  h.addrFind.mockResolvedValue({ id: 'a1', userId: 'cust-1', phone: LEGACY });
  h.addrUpdate.mockResolvedValue({ id: 'a1' });
});

describe('PUT /auth/me with a legacy stored phone', () => {
  it('a name-only edit that echoes the legacy phone is accepted and the phone is not written', async () => {
    const res = await request(app)
      .put('/api/v1/auth/me')
      .send({ firstName: 'Nour', phone: LEGACY });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(h.updateProfile).toHaveBeenCalledTimes(1);
    expect(h.updateProfile.mock.calls[0]![1]).toEqual({ firstName: 'Nour' });
  });
  it('a CHANGED bad phone is a field-level 400 on phone', async () => {
    const res = await request(app)
      .put('/api/v1/auth/me')
      .send({ firstName: 'Nour', phone: 'call me' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/phone/i);
    expect(h.updateProfile).not.toHaveBeenCalled();
  });
  it.each([
    ['changed', '٠١٠٠ ١٢٣-٤٥٦٧ ext 2'],
    ['cleared', '   '],
  ])(
    'a stored phone %s without a recent proof is refused, nothing is written',
    async (_, phone) => {
      const res = await request(app).put('/api/v1/auth/me').send({ firstName: 'Nour', phone });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('STEP_UP_REQUIRED');
      expect(h.updateProfile).not.toHaveBeenCalled();
    }
  );
  it('with a recent proof a messy valid phone is stored normalised', async () => {
    h.proof.mockResolvedValue('cust-1');
    await request(app).put('/api/v1/auth/me').send({ phone: '٠١٠٠ ١٢٣-٤٥٦٧ ext 2' }).expect(200);
    expect(h.updateProfile.mock.calls[0]![1]).toEqual({ phone: '01001234567' });
  });
  it('with a recent proof a blank CLEARS it (the service gets an empty string, so the consent tied to the number is revoked)', async () => {
    h.proof.mockResolvedValue('cust-1');
    await request(app).put('/api/v1/auth/me').send({ phone: '   ' }).expect(200);
    expect(h.updateProfile.mock.calls[0]![1]).toEqual({ phone: '' });
  });
  it('the same number in another spelling is not a change: no proof is asked, it is stored normalised', async () => {
    h.getProfile.mockResolvedValue({ id: 'cust-1', phone: '+201001234567' });
    await request(app).put('/api/v1/auth/me').send({ phone: '0100 123 4567' }).expect(200);
    expect(h.proof).not.toHaveBeenCalled();
    expect(h.updateProfile.mock.calls[0]![1]).toEqual({ phone: '01001234567' });
  });
});

describe('PUT /addresses/:id with a legacy stored phone', () => {
  it('an edit of the street that echoes the legacy phone is accepted; the phone is left alone', async () => {
    const res = await request(app)
      .put('/api/v1/addresses/a1')
      .send({ address1: '5 New St', phone: LEGACY });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const data = h.addrUpdate.mock.calls[0]![0].data;
    expect(data.address1).toBe('5 New St');
    expect('phone' in data).toBe(false);
  });
  it('a changed messy-but-valid phone is stored normalised', async () => {
    await request(app)
      .put('/api/v1/addresses/a1')
      .send({ phone: '+20 (100) 123-4567' })
      .expect(200);
    expect(h.addrUpdate.mock.calls[0]![0].data.phone).toBe('+201001234567');
  });
  it('a changed bad phone is a field-level 400 and nothing is written', async () => {
    const res = await request(app).put('/api/v1/addresses/a1').send({ phone: '12345' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.phone[0]).toBe('Invalid phone number');
    expect(h.addrUpdate).not.toHaveBeenCalled();
  });
  it('a blank clears the phone to null, never ""', async () => {
    await request(app).put('/api/v1/addresses/a1').send({ phone: '  ' }).expect(200);
    expect(h.addrUpdate.mock.calls[0]![0].data.phone).toBeNull();
  });
});
