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
}));

vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-1', role: 'super_admin' };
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
  hubOnD1: async () => false,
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
