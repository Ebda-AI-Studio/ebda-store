/**
 * GET /stores/:storeId/suspension with the REAL authorize + requireStoreAccess (only authenticate is replaced and the scoped
 * client is a fake keyed by store): a store_admin of store A asking for store B is refused and learns nothing, an owner of a
 * healthy store gets { suspended: false }.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({ caller: { userId: 'owner-a', role: 'store_admin' } }));

vi.mock('@ebda/database', async importOriginal => {
  const actual = await importOriginal<typeof import('@ebda/database')>();
  const stores: Record<string, any> = {
    '11111111-1111-4111-8111-111111111111': {
      id: '11111111-1111-4111-8111-111111111111',
      ownerId: 'owner-a',
      name: 'A',
      status: 'active',
      billingSuspendedReason: null,
    },
    '22222222-2222-4222-8222-222222222222': {
      id: '22222222-2222-4222-8222-222222222222',
      ownerId: 'owner-b',
      name: 'B',
      status: 'suspended',
      billingSuspendedReason: null,
    },
  };
  const prisma = {
    store: { findUnique: async ({ where }: any) => stores[where.id] ?? null },
    trustRequest: { findFirst: async () => null },
  };
  return {
    ...actual,
    prisma,
    withStore: async (_s: string, fn: (tx: typeof prisma) => unknown) => fn(prisma),
  };
});
vi.mock('@api/middleware/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/middleware/auth')>();
  return {
    ...actual,
    authenticate: (req: any, _res: any, next: any) => {
      req.user = { userId: h.caller.userId, role: h.caller.role, email: 'o@example.com' };
      next();
    },
  };
});
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/require-verified-email', () => ({
  requireVerifiedEmail: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/tenant-context', () => ({
  tenantContext: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/security')>()),
  auditLog: vi.fn(async () => undefined),
  writeLimiter: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/services/platform/access-d1', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/services/platform/access-d1')>()),
  onAccessD1: async () => false,
}));

let app: Express;
beforeAll(async () => {
  const support = (await import('@api/routes/support.routes')).default;
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use(express.json());
  app.use('/stores', support);
  app.use(errorHandler as any);
});

describe('GET /stores/:storeId/suspension with the real store guard', () => {
  it('the owner of a healthy store reads { suspended: false }', async () => {
    h.caller = { userId: 'owner-a', role: 'store_admin' };
    const res = await request(app).get(`/stores/${A}/suspension`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ suspended: false });
  });

  it("a store_admin of store A asking for store B's suspension is refused (403) and reads nothing", async () => {
    h.caller = { userId: 'owner-a', role: 'store_admin' };
    const res = await request(app).get(`/stores/${B}/suspension`);
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toMatch(/suspended|reason/i);
  });

  it('an unknown store id is a 404', async () => {
    const res = await request(app).get(`/stores/33333333-3333-4333-8333-333333333333/suspension`);
    expect(res.status).toBe(404);
  });
});
