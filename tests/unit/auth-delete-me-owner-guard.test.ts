/**
 * ACCOUNT-CLOSE-2 (and OFFBOARD-1): every route that can end a merchant or staff account refuses while the person owns any store,
 * names each store in both languages, and changes nothing: no login, no store, no audit row. Someone who owns none goes through.
 * A customer (owns no store) is never asked.
 *
 * The real closing service runs here; the reads and the erasing steps are doubles. Mutation: drop `assertOwnsNoStore` from
 * DELETE /me or POST /me/erase, or the owned-store check from closeNonCustomerAccount -> that route's refusals redden.
 *
 * Row 4189: a platform admin's own account is refused on the same three routes, decided by the account's role and not the
 * token's. Mutation: drop `refusePlatformAdmin` from a route -> that route's admin cases redden.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  auditLog: vi.fn(),
  billed: vi.fn(),
  owned: vi.fn(),
  pending: {} as Record<string, string>,
  erase: vi.fn(),
  run: vi.fn(),
  setStatus: vi.fn(),
  accounts: vi.fn(async (..._ids: unknown[]): Promise<Array<{ role: string }>> => []),
  withUser: vi.fn(),
  caller: { userId: 'owner-1', role: 'store_admin' },
}));

// LEGAL-STOP-1223: these assert the dated words, which come back when the hold is lifted.
vi.mock('@api/config/store-deletion-hold', () => ({ storeDeletionHeld: () => false }));
vi.mock('@ebda/database', () => ({
  prisma: {},
  withUser: (...a: unknown[]) => h.withUser(...a),
  withStore: vi.fn(),
  runInTenantContext: vi.fn(),
}));
vi.mock('@api/middleware/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/middleware/auth')>();
  return {
    ...actual,
    authenticate: (req: any, _res: any, next: any) => {
      req.user = { userId: h.caller.userId, role: h.caller.role };
      next();
    },
    rejectAdminOnMerchantOrigin: (_q: any, _s: any, n: any) => n(),
    rejectImpersonated: (_q: any, _s: any, n: any) => n(),
  };
});
vi.mock('@api/services/account-closure-guard', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/services/account-closure-guard')>();
  return { ...actual, liveBilledStoresOf: (...a: unknown[]) => h.billed(...a) };
});
vi.mock('@api/services/account-closure.wiring', () => ({
  closureDeps: () => ({
    env: { PDPL_CF_ERASURE_ENABLED: 'true' },
    ownedStoreIds: (...a: unknown[]) => h.owned(...a),
    describeStores: async (ids: string[]) =>
      ids.map(id => ({
        id,
        name: `Shop ${id}`,
        deletionRequest: h.pending[id]
          ? {
              id: 'd1',
              requestedBy: 'owner-1',
              requestedAt: '2099-01-01T00:00:00.000Z',
              executeAfter: h.pending[id],
              state: 'pending',
            }
          : null,
      })),
    loginSurfaces: () => [],
    claimClosing: async () => true,
    recordRequest: vi.fn(),
    run: (...a: unknown[]) => h.run(...a),
  }),
}));
vi.mock('@api/lib/identity-client', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/lib/identity-client')>();
  return {
    ...actual,
    getAccountsBrief: (...a: unknown[]) => h.accounts(...a),
    isIdentityManagedUser: vi.fn(async () => true),
    setAccountStatus: (...a: unknown[]) => h.setStatus(...a),
  };
});
vi.mock('@api/lib/customer-auth', () => ({
  customerAuthRoute: vi.fn(async () => ({ kind: 'pg' })),
}));
vi.mock('@api/lib/wa/consent', () => ({ revokeForAccount: vi.fn() }));
vi.mock('@api/services/auth.service', () => ({
  AuthService: { eraseAccount: (...a: unknown[]) => h.erase(...a) },
  eraseNeedsCrmReview: () => false,
  GENERIC_RESEND_VERIFICATION_RESULT: { success: true, message: '' },
}));
vi.mock('@api/middleware/security', async () => {
  const pass = (_q: any, _s: any, n: any) => n();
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
    writeLimiter: pass,
    verifyEmailLimiter: pass,
    auditLog: h.auditLog,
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
beforeEach(() => {
  vi.clearAllMocks();
  h.caller = { userId: 'owner-1', role: 'store_admin' };
  h.pending = {};
  h.withUser.mockResolvedValue({ storeId: null, phone: null });
  h.owned.mockResolvedValue([]);
  h.billed.mockResolvedValue([]);
  h.erase.mockResolvedValue({});
  h.run.mockResolvedValue({ status: 'done', surfaces: [], errors: [] });
  h.accounts.mockResolvedValue([]);
});

const ROUTES = [
  ['post', '/me/close-account', () => h.run],
  ['post', '/me/erase', () => h.erase],
  ['delete', '/me', () => h.setStatus],
] as const;

describe.each(ROUTES)('%s /auth%s', (method, path, act) => {
  const send = () => request(app)[method](`/api/v1/auth${path}`);
  const refused = async (code: string) => {
    const res = await send();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(code);
    for (const f of [h.run, h.erase, h.setStatus, h.withUser, h.auditLog])
      expect(f).not.toHaveBeenCalled();
    return res.body.error.details as { messageEn: string; messageAr: string };
  };

  it('refuses an owner of two shops and names both, in both languages', async () => {
    h.owned.mockResolvedValue(['s1', 's2']);
    const { messageEn, messageAr } = await refused('OWNER_STILL_OWNS_STORES');
    for (const text of [messageEn, messageAr]) {
      expect(text).toContain('Shop s1');
      expect(text).toContain('Shop s2');
    }
  });

  it('refuses an owner of one free shop', async () => {
    h.owned.mockResolvedValue(['s1']);
    const { messageEn } = await refused('OWNER_STILL_OWNS_STORES');
    expect(messageEn).toContain('"Shop s1" is still open');
  });

  it('refuses while a shop is in its 14-day wait, and says the date', async () => {
    h.owned.mockResolvedValue(['s1']);
    h.pending = { s1: '2099-01-15T00:00:00.000Z' };
    const { messageEn, messageAr } = await refused('OWNER_STILL_OWNS_STORES');
    expect(messageEn).toContain('"Shop s1" will be deleted on 2099-01-15.');
    expect(messageAr).toContain('«Shop s1» هيتمسح يوم 2099-01-15.');
  });

  it('refuses an owner with a billed shop under its own code (OFFBOARD-1), the shop named', async () => {
    h.owned.mockResolvedValue(['s1']);
    h.billed.mockResolvedValue(['s1']);
    const { messageAr } = await refused('OWNER_HAS_LIVE_BILLED_STORE');
    expect(messageAr).toContain('«Shop s1» عليه اشتراك لسه شغال');
  });

  it.each(['staff', 'store_admin'])('lets a %s who owns no shop go through', async role => {
    h.caller = { userId: 'member-1', role };
    const res = await send();
    expect(res.status).toBe(200);
    expect(act()).toHaveBeenCalledTimes(1);
  });
});

describe.each(ROUTES)('platform admin: %s /auth%s', (method, path) => {
  const send = () => request(app)[method](`/api/v1/auth${path}`);
  const untouched = () => {
    for (const f of [h.owned, h.billed, h.run, h.erase, h.setStatus, h.withUser, h.auditLog])
      expect(f).not.toHaveBeenCalled();
  };

  it.each(['super_admin', 'store_admin', 'staff'])(
    'is refused when the token reads %s, and nothing is touched',
    async role => {
      h.accounts.mockResolvedValue([{ role: 'super_admin' }]);
      h.caller = { userId: 'admin-1', role };
      const res = await send();
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('OPERATOR_ONLY');
      expect(res.body.error.message).toContain('أدمن المنصة');
      expect(res.body.error.message).toContain('platform admin');
      expect(h.accounts).toHaveBeenCalledWith(['admin-1']);
      untouched();
    }
  );

  it('closes nothing when the account role cannot be read', async () => {
    h.accounts.mockRejectedValue(new Error('identity unreachable'));
    expect((await send()).status).toBeGreaterThanOrEqual(500);
    untouched();
  });
});

describe('a customer is never checked (owns no store)', () => {
  it.each([
    ['post', '/me/erase'],
    ['delete', '/me'],
  ] as const)('%s %s', async (method, path) => {
    h.caller = { userId: 'cust-1', role: 'customer' };
    await request(app)[method](`/api/v1/auth${path}`);
    expect(h.owned).not.toHaveBeenCalled();
    expect(h.billed).not.toHaveBeenCalled();
    expect(h.accounts).not.toHaveBeenCalled();
  });
});
