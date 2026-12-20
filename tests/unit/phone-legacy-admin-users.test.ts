/**
 * PR 849 review (minor 7): PUT /admin/users/:id (super_admin) edits other fields of an account whose old phone no longer meets
 * the shared rule. The unchanged legacy phone is not a phone change; a CHANGED bad one is a 400; a messy valid one is stored normalised.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  actorRole: 'super_admin',
  hubOnD1: vi.fn(),
  getAccountsBrief: vi.fn(),
  getAccountState: vi.fn(),
}));

vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-1', role: h.actorRole };
    next();
  },
  authorize: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_req: any, _res: any, next: any) => next(),
  requireRecentLogin: (_req: any, _res: any, next: any) => next(),
  assertRecentLogin: () => undefined,
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  // the real module underneath, so a limiter main adds later never breaks this file at import
  ...(await importOriginal<typeof import('@api/middleware/security')>()),
  auditLog: vi.fn(),
}));
vi.mock('@api/middleware/tenant-context', () => ({
  userContext: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  platformUserContext: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('@api/lib/identity-client', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/identity-client')>()),
  getAccountsBrief: h.getAccountsBrief,
  getAccountState: h.getAccountState,
}));
vi.mock('@api/lib/platform-hub', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/platform-hub')>()),
  hubOnD1: h.hubOnD1,
  hubUsers: (accounts: unknown[]) => accounts,
}));
vi.mock('@ebda/database', async importOriginal => {
  const actual = await importOriginal<typeof import('@ebda/database')>();
  return {
    ...actual,
    asPlatformOperator: (_u: string, fn: () => unknown) => fn(),
    prisma: { user: { findUnique: h.findUnique, update: h.update } },
  };
});

import adminRoutes from '@api/routes/admin.routes';
import { errorHandler } from '@api/middleware/error-handler';

const LEGACY = 'ask for Sara';
const app = () => {
  const a = express();
  a.use(express.json());
  a.use('/admin', adminRoutes);
  a.use(errorHandler);
  return a;
};
beforeEach(() => {
  vi.clearAllMocks();
  h.getAccountsBrief.mockReset();
  h.getAccountState.mockReset();
  h.actorRole = 'super_admin';
  h.hubOnD1.mockResolvedValue(false);
  h.findUnique.mockResolvedValue({
    id: 'u1',
    email: 'a@b.com',
    role: 'store_admin',
    status: 'active',
    storeId: null,
    phone: LEGACY,
  });
  h.update.mockResolvedValue({ id: 'u1' });
});

describe('PUT /admin/users/:id with a legacy stored phone', () => {
  it('a name edit that echoes the legacy phone is accepted and the phone is not written', async () => {
    const res = await request(app())
      .put('/admin/users/u1')
      .send({ firstName: 'Sara', phone: LEGACY });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const data = h.update.mock.calls[0]![0].data;
    expect(data.firstName).toBe('Sara');
    expect(data.phone).toBeUndefined();
  });
  it('a changed bad phone is a 400 and nothing is written', async () => {
    const res = await request(app()).put('/admin/users/u1').send({ phone: '12345' });
    expect(res.status).toBe(400);
    expect(h.update).not.toHaveBeenCalled();
  });
  it('a messy valid phone is stored normalised; a blank clears to null', async () => {
    await request(app()).put('/admin/users/u1').send({ phone: '٠١٠٠ ١٢٣-٤٥٦٧' }).expect(200);
    expect(h.update.mock.calls[0]![0].data.phone).toBe('01001234567');
    await request(app()).put('/admin/users/u1').send({ phone: ' ' }).expect(200);
    expect(h.update.mock.calls[1]![0].data.phone).toBeNull();
  });
});

describe('GET /admin/users/:id registered phone', () => {
  beforeEach(() => {
    h.hubOnD1.mockResolvedValue(true);
    h.getAccountsBrief.mockResolvedValue([{ id: 'u1', role: 'store_admin' }]);
    h.getAccountState.mockResolvedValue({ phone: '+12025550143', mfaEnabled: true });
  });

  it('uses the canonical account phone, returns no other private state, and disallows caching', async () => {
    const res = await request(app()).get('/admin/users/u1').expect(200);
    expect(h.getAccountState).toHaveBeenCalledExactlyOnceWith('u1');
    expect(res.body.data.user).toEqual({
      id: 'u1',
      role: 'store_admin',
      registeredPhone: '+12025550143',
    });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it.each(['store_admin', 'staff', 'customer'])(
    'denies %s before the account is looked up',
    async role => {
      h.actorRole = role;
      await request(app()).get('/admin/users/u1').expect(403);
      expect(h.getAccountsBrief).not.toHaveBeenCalled();
      expect(h.getAccountState).not.toHaveBeenCalled();
    }
  );

  it('distinguishes an unregistered phone from an unavailable account-state read', async () => {
    h.getAccountState
      .mockResolvedValueOnce({ phone: null })
      .mockRejectedValueOnce(new Error('unavailable'));
    const missing = await request(app()).get('/admin/users/u1').expect(200);
    expect(missing.body.data.user.registeredPhone).toBeNull();
    const unavailable = await request(app()).get('/admin/users/u1').expect(200);
    expect(unavailable.body.data.user).not.toHaveProperty('registeredPhone');
  });

  it('does not look up the phone for a missing user', async () => {
    h.getAccountsBrief.mockResolvedValue([]);
    await request(app()).get('/admin/users/u1').expect(404);
    expect(h.getAccountState).not.toHaveBeenCalled();
  });
});
