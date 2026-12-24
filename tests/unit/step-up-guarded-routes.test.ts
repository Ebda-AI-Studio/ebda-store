/**
 * TEN-4 coverage: every credential-class route runs `requireRecentLogin`, and that guard refuses a token with a stale or missing
 * `auth_time`. One negative case per route, run through the route's OWN middleware chain (so a route that loses the guard, or a
 * new guarded route nobody listed here, fails this file). The positive path (a fresh sign-in passes) is exercised by the
 * integration and workerd suites with identity tokens (tests/helpers/identity-session.ts, workers-test/helpers.ts).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import merchantKeyRoutes from '@api/routes/merchant-key.routes';
import agentCredentialRoutes from '@api/routes/agent-credential.routes';
import agentActivityRoutes from '@api/routes/agent-activity.routes';
import paymentSettingsRoutes from '@api/routes/payment-settings.routes';
import staffRoutes from '@api/routes/staff.routes';
import affiliateRoutes from '@api/routes/affiliate.routes';
import notificationRoutes from '@api/routes/notification.routes';
import storeDeletionRoutes from '@api/routes/store-deletion.routes';
import shippingCarrierRoutes from '@api/routes/shipping-carrier.routes';
import financeRoutes from '@api/routes/finance.routes';
import adminRoutes from '@api/routes/admin.routes';
import { assistantAdminRoutes } from '@api/routes/assistant.routes';
import { requireRecentLogin, STEP_UP_MAX_AGE_SECONDS } from '@api/middleware/require-mfa';
import {
  adminUserEditNeedsStepUp,
  isLoginRecent,
  STEP_UP_MAX_FUTURE_SKEW_SECONDS,
} from '@api/lib/step-up';
import { rejectImpersonated } from '@api/middleware/auth';

type Layer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: unknown }>;
  };
};

/** The guarded routes, enumerated from the route files (`requireRecentLogin,` in each chain). */
const GUARDED: Array<{ family: string; router: unknown; method: string; path: string }> = [
  {
    family: 'merchant keys',
    router: merchantKeyRoutes,
    method: 'post',
    path: '/:id/integrations/merchant-keys',
  },
  {
    family: 'merchant keys',
    router: merchantKeyRoutes,
    method: 'put',
    path: '/:id/integrations/merchant-mcp/write-switch',
  },
  {
    family: 'merchant keys',
    router: merchantKeyRoutes,
    method: 'delete',
    path: '/:id/integrations/merchant-keys/:keyId',
  },
  {
    family: 'assistant activity',
    router: agentActivityRoutes,
    method: 'put',
    path: '/:id/integrations/agent-activity/settings',
  },
  {
    family: 'assistant activity',
    router: agentActivityRoutes,
    method: 'post',
    path: '/:id/integrations/agent-activity/requests/:requestId/approve',
  },
  {
    family: 'agent key',
    router: agentCredentialRoutes,
    method: 'post',
    path: '/:id/integrations/agent-key',
  },
  {
    family: 'agent key',
    router: agentCredentialRoutes,
    method: 'delete',
    path: '/:id/integrations/agent-key',
  },
  {
    family: 'payment settings',
    router: paymentSettingsRoutes,
    method: 'post',
    path: '/store/:storeId',
  },
  {
    family: 'payment settings',
    router: paymentSettingsRoutes,
    method: 'put',
    path: '/store/:storeId/:provider/credentials',
  },
  { family: 'staff', router: staffRoutes, method: 'post', path: '/' },
  { family: 'staff', router: staffRoutes, method: 'delete', path: '/invites/:inviteId' },
  { family: 'staff', router: staffRoutes, method: 'delete', path: '/:userId' },
  {
    family: 'assistant platform flags',
    router: assistantAdminRoutes,
    method: 'put',
    path: '/flags',
  },
  {
    family: 'affiliate payout release',
    router: affiliateRoutes,
    method: 'post',
    path: '/:storeId/affiliates/:id/payouts',
  },
  {
    family: 'admin users (role change / owner invite / removal)',
    router: adminRoutes,
    method: 'post',
    path: '/users',
  },
  {
    family: 'admin users (role change / owner invite / removal)',
    router: adminRoutes,
    method: 'delete',
    path: '/users/:id',
  },
  {
    family: 'admin money-out / impersonation (STAMP-CLASSES-1)',
    router: adminRoutes,
    method: 'post',
    path: '/billing/events/:id/manual-refund',
  },
  {
    family: 'admin money-out / impersonation (STAMP-CLASSES-1)',
    router: adminRoutes,
    method: 'post',
    path: '/billing/events/:id/refund',
  },
  {
    family: 'admin money-out / impersonation (STAMP-CLASSES-1)',
    router: adminRoutes,
    method: 'post',
    path: '/impersonate',
  },
  {
    family: 'COD statement import undo (reverses ledger entries)',
    router: shippingCarrierRoutes,
    method: 'post',
    path: '/:storeId/cod-reconciliation/batches/:entryId/undo',
  },
  {
    family: 'card payout import undo (reverses a ledger entry)',
    router: financeRoutes,
    method: 'post',
    path: '/:storeId/finance/gateway-payouts/:payoutId/undo',
  },
  {
    family: 'card payout line settled (writes to the ledger)',
    router: financeRoutes,
    method: 'post',
    path: '/:storeId/finance/gateway-payouts/:payoutId/lines/:lineId/settle',
  },
  {
    family: 'card payout line settlement taken back (reverses a ledger entry)',
    router: financeRoutes,
    method: 'post',
    path: '/:storeId/finance/gateway-payouts/:payoutId/lines/:lineId/unsettle',
  },
  {
    family: 'notification channels',
    router: notificationRoutes,
    method: 'put',
    path: '/:storeId/notifications/configs/:channel',
  },
  {
    family: 'notification channels',
    router: notificationRoutes,
    method: 'delete',
    path: '/:storeId/notifications/configs/:channel',
  },
  {
    family: 'owner store deletion (irreversible: the preview that issues the token)',
    router: storeDeletionRoutes,
    method: 'post',
    path: '/stores/:storeId/deletion/preview',
  },
  {
    family: 'owner store deletion (irreversible: the schedule)',
    router: storeDeletionRoutes,
    method: 'post',
    path: '/stores/:storeId/deletion',
  },
  {
    family: 'super admin releases a deletion we held (irreversible once it runs)',
    router: storeDeletionRoutes,
    method: 'post',
    path: '/stores/:storeId/deletion/release',
  },
  {
    family: 'whole-store export (every customer personal data: the preview that issues the token)',
    router: storeDeletionRoutes,
    method: 'post',
    path: '/stores/:storeId/export/preview',
  },
  {
    family: 'whole-store export (the download itself)',
    router: storeDeletionRoutes,
    method: 'post',
    path: '/stores/:storeId/export',
  },
];

const chainOf = (router: unknown, method: string, path: string) =>
  (router as { stack: Layer[] }).stack
    .find(l => l.route?.path === path && l.route.methods[method])
    ?.route?.stack.map(h => h.handle as (...a: unknown[]) => unknown) ?? null;

/** Run one handler as Express would; resolves with what it passed to next(). */
const run = (h: (...a: unknown[]) => unknown, req: Partial<Request>) =>
  new Promise<unknown>(resolve => {
    const next: NextFunction = err => resolve(err ?? 'next');
    void h(req, {} as Response, next);
  });

describe('credential-class routes are behind requireRecentLogin (TEN-4)', () => {
  it('the list covers every guarded route in the route files (a new guarded route must be added here)', () => {
    const dir = join(__dirname, '../../apps/api/src/routes');
    let found = 0;
    for (const f of readdirSync(dir))
      if (f.endsWith('.routes.ts')) {
        // Count every USE of the guard (one-line chains included), not imports or comments.
        const src = readFileSync(join(dir, f), 'utf8')
          .replace(/import[^;]*;/g, '')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '');
        found += (src.match(/\brequireRecentLogin\b/g) ?? []).length;
      }
    expect(found).toBe(GUARDED.length);
  });

  for (const g of GUARDED) {
    describe(`${g.family}: ${g.method.toUpperCase()} ${g.path}`, () => {
      const chain = chainOf(g.router, g.method, g.path);

      it('has requireRecentLogin in its chain', () => {
        expect(chain, 'route not found').not.toBeNull();
        expect(chain!.includes(requireRecentLogin as never)).toBe(true);
      });

      it('refuses a token with no auth_time (403 STEP_UP_REQUIRED)', async () => {
        const guard = chain!.find(h => h === (requireRecentLogin as never))!;
        expect(await run(guard, {})).toMatchObject({ statusCode: 403, code: 'STEP_UP_REQUIRED' });
      });

      it('refuses a stale sign-in (older than the step-up window)', async () => {
        const guard = chain!.find(h => h === (requireRecentLogin as never))!;
        const stale = Math.floor(Date.now() / 1000) - STEP_UP_MAX_AGE_SECONDS - 60;
        const req = { accountsAuthTime: stale } as Partial<Request>;
        expect(await run(guard, req)).toMatchObject({ statusCode: 403, code: 'STEP_UP_REQUIRED' });
      });

      it('lets a fresh sign-in through', async () => {
        const guard = chain!.find(h => h === (requireRecentLogin as never))!;
        const req = { accountsAuthTime: Math.floor(Date.now() / 1000) } as Partial<Request>;
        expect(await run(guard, req)).toBe('next');
      });
    });
  }

  it('the guard itself is unchanged: fail closed on a missing claim', () => {
    const next = vi.fn();
    requireRecentLogin({} as Request, {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ code: 'STEP_UP_REQUIRED' });
  });
});

/**
 * Order: the role gate (whatever runs before the step-up guard) must refuse a wrong-role caller FIRST, so a non-admin never learns
 * the step-up state and the guard never replaces the role check. Run the chain with a customer on a stale sign-in: the first
 * refusal must not be STEP_UP_REQUIRED, and the guard must not be the first handler to speak.
 */
describe('requireRecentLogin runs AFTER the role / auth gate on every guarded route', () => {
  for (const g of GUARDED) {
    it(`${g.family}: ${g.method.toUpperCase()} ${g.path}`, async () => {
      const chain = chainOf(g.router, g.method, g.path)!;
      const idx = chain.indexOf(requireRecentLogin as never);
      expect(idx).toBeGreaterThan(0); // never the first handler: something authenticates / authorises before it
      const req = {
        user: { userId: 'u', role: 'customer' },
        accountsAuthTime: 1,
        headers: {},
      } as unknown as Partial<Request>;
      let refused: unknown = null;
      let refusedAt = -1;
      for (let i = 0; i < idx && refused === null; i++) {
        try {
          // a gate refuses either by next(err) (AppError.statusCode) or by answering itself (res.status(n).json(...))
          const r = await Promise.race([
            new Promise<unknown>(resolve => {
              const res = {
                status(n: number) {
                  resolve({ statusCode: n });
                  return this;
                },
                json: () => res,
              } as unknown as Response;
              void chain[i](req, res, ((err?: unknown) => resolve(err ?? 'next')) as NextFunction);
            }),
            new Promise(res => setTimeout(() => res('next'), 50)),
          ]);
          if (r !== 'next') {
            refused = r;
            refusedAt = i;
          }
        } catch (e) {
          refused = e;
          refusedAt = i;
        }
      }
      expect(refused, 'a handler before the guard must refuse a customer').not.toBeNull();
      expect(refused).not.toMatchObject({ code: 'STEP_UP_REQUIRED' });
      // the role / auth gate is a real refusal (401 or 403), and it sits at an index below the step-up guard
      expect([401, 403]).toContain((refused as { statusCode?: number }).statusCode);
      expect(refusedAt).toBeLessThan(idx);
    });
  }
});

describe('isLoginRecent rejects a future auth_time beyond the skew allowance', () => {
  const now = 1_800_000_000_000;
  const s = now / 1000;
  it('allowance is at most 60 s', () => {
    expect(STEP_UP_MAX_FUTURE_SKEW_SECONDS).toBeLessThanOrEqual(60);
  });
  it('accepts now, a small skew ahead and the window edge', () => {
    expect(isLoginRecent(s, now)).toBe(true);
    expect(isLoginRecent(s + STEP_UP_MAX_FUTURE_SKEW_SECONDS, now)).toBe(true);
    expect(isLoginRecent(s - STEP_UP_MAX_AGE_SECONDS, now)).toBe(true);
  });
  it('refuses beyond the skew, far future, stale, missing, NaN', () => {
    expect(isLoginRecent(s + STEP_UP_MAX_FUTURE_SKEW_SECONDS + 1, now)).toBe(false);
    expect(isLoginRecent(s + 86_400 * 365, now)).toBe(false);
    expect(isLoginRecent(s - STEP_UP_MAX_AGE_SECONDS - 1, now)).toBe(false);
    for (const t of [0, null, undefined, NaN, Infinity]) expect(isLoginRecent(t, now)).toBe(false);
  });
});

describe('staff removal / invite revoke refuse an impersonated session BEFORE the step-up check', () => {
  const impersonated = { user: { impersonatedBy: 'support-1' } } as Partial<Request>;
  const owner = { user: {} } as Partial<Request>;
  const callGuard = (h: (...a: unknown[]) => unknown, req: Partial<Request>) => {
    let status = 0;
    let body: unknown;
    const res = {
      status(s: number) {
        status = s;
        return this;
      },
      json(b: unknown) {
        body = b;
        return this;
      },
    } as unknown as Response;
    const next = vi.fn();
    void h(req, res, next);
    return { status, body, nexted: next.mock.calls.length === 1 };
  };

  for (const [method, p] of [
    ['delete', '/invites/:inviteId'],
    ['delete', '/:userId'],
  ] as const) {
    describe(`${method.toUpperCase()} ${p}`, () => {
      const chain = chainOf(staffRoutes, method, p)!;
      it('mounts rejectImpersonated before requireRecentLogin (same order as adding staff)', () => {
        const a = chain.indexOf(rejectImpersonated as never);
        const b = chain.indexOf(requireRecentLogin as never);
        expect(a).toBeGreaterThan(-1);
        expect(a).toBeLessThan(b);
      });
      it('an impersonated session gets 403 IMPERSONATION_FORBIDDEN', () => {
        const r = callGuard(chain[chain.indexOf(rejectImpersonated as never)], impersonated);
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ error: { code: 'IMPERSONATION_FORBIDDEN' } });
        expect(r.nexted).toBe(false);
      });
      it('a normal owner passes through unchanged', () => {
        const r = callGuard(chain[chain.indexOf(rejectImpersonated as never)], owner);
        expect(r.nexted).toBe(true);
      });
    });
  }
});

/**
 * PUT /admin/users/:id asks for the step-up INSIDE the handler, only for a credential-class change: a name edit needs none
 * (live finding 2026-12-01: a name-only edit of a staff user was blocked by the step-up dialog).
 */
describe('PUT /admin/users/:id: step-up only for a credential-class change', () => {
  const stored = { email: 'a@b.co', role: 'staff', status: 'active' };
  it('the route carries no blanket requireRecentLogin (the handler decides) and still gates the role first', () => {
    const chain = chainOf(adminRoutes, 'put', '/users/:id')!;
    expect(chain.includes(requireRecentLogin as never)).toBe(false);
    expect(
      readFileSync(join(__dirname, '../../apps/api/src/routes/admin.routes.ts'), 'utf8')
    ).toMatch(/adminUserEditNeedsStepUp\(data, existing\)\) assertRecentLogin\(req\)/);
  });
  it('name-only edits (the form re-sends the loaded e-mail) need none', () => {
    expect(adminUserEditNeedsStepUp({ firstName: 'Sarah' }, stored)).toBe(false);
    expect(
      adminUserEditNeedsStepUp({ firstName: 'S', lastName: 'K', email: 'A@B.co' }, stored)
    ).toBe(false);
    expect(
      adminUserEditNeedsStepUp({ firstName: 'S', role: 'staff', status: 'active' }, stored)
    ).toBe(false);
  });
  it('role, status, e-mail, phone, password and anything unknown need it', () => {
    for (const data of [
      { role: 'store_admin' },
      { status: 'suspended' },
      { email: 'other@b.co' },
      { phone: '+201000000000' },
      { phone: null },
      { password: 'longenough1' },
      { somethingNew: 1 },
    ])
      expect(adminUserEditNeedsStepUp(data, stored), JSON.stringify(data)).toBe(true);
  });
  it('a store-DO customer (nothing stored to compare) needs it for a status change, not for a name', () => {
    expect(adminUserEditNeedsStepUp({ status: 'inactive', storeId: 's1' }, null)).toBe(true);
    expect(adminUserEditNeedsStepUp({ firstName: 'S' }, null)).toBe(false);
    // storeId is a tenant selector, never free
    expect(adminUserEditNeedsStepUp({ storeId: 's1' }, null)).toBe(true);
    expect(adminUserEditNeedsStepUp({ firstName: 'S', storeId: 's1' }, stored)).toBe(true);
  });
});
