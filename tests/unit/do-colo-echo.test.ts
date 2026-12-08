/** Ruling PERF-AUTHSTATE-1 (measurement): the placement echo is flag-gated, super_admin + MFA, mounted before the admin catch-all, and reports per-instance colo + RTT. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const asked: string[] = [];
vi.mock('../../apps/api/src/cf/bindings', () => ({
  cfBindings: () => ({
    AUTH_STATE: {
      idFromName: (n: string) => n,
      get: (id: string) => ({
        colo: async () => {
          asked.push(id);
          if (id === 'shard-3') throw new Error('down');
          return id.startsWith('cachegen') ? 'CDG' : 'FRA';
        },
      }),
    },
  }),
  cfWaitUntil: () => undefined,
}));

// The token check and the MFA lookup need the identity service; the role check (authorize) is the real one.
vi.mock('../../apps/api/src/middleware/auth', async original => ({
  ...(await original<typeof import('../../apps/api/src/middleware/auth')>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    const role = req.get('x-test-role');
    if (role) req.user = { userId: 'u1', role } as never;
    next(role ? undefined : new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
  },
}));
vi.mock('../../apps/api/src/middleware/require-mfa', () => ({
  requireMfaEnrolled: (req: Request, _res: Response, next: NextFunction) =>
    next(
      req.get('x-test-mfa') === 'yes'
        ? undefined
        : new AppError(403, 'MFA_REQUIRED', 'MFA required')
    ),
}));

import { CACHEGEN_SHARD, authStateColos } from '../../apps/api/src/cf/auth-state-client';
import { AppError, errorHandler } from '../../apps/api/src/middleware/error-handler';
import { adminDoColoRoutes } from '../../apps/api/src/routes/admin-do-colo.routes';

const read = (p: string) => readFileSync(path.resolve(__dirname, '../..', p), 'utf8');

describe('authStateColos', () => {
  it('names each instance, reports its colo and an rtt, and a failing one as null', async () => {
    const r = await authStateColos([0, 3, CACHEGEN_SHARD, CACHEGEN_SHARD - 1]);
    expect(r.map(x => x.name)).toEqual(['shard-0', 'shard-3', 'cachegen', 'cachegen-s0']);
    expect(r.map(x => x.colo)).toEqual(['FRA', null, 'CDG', 'CDG']);
    for (const x of r) expect(Number.isInteger(x.rttMs)).toBe(true);
    expect(asked).toContain('cachegen-s0');
  });
});

describe('GET /admin/do-colo', () => {
  const app = express().use('/admin', adminDoColoRoutes).use(errorHandler);
  const get = (role?: string, mfa = 'yes') => {
    const r = request(app).get('/admin/do-colo').set('x-test-mfa', mfa);
    return role ? r.set('x-test-role', role) : r;
  };
  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal('fetch', async () => new Response('fl=1\ncolo=CAI\n'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('is 404 for a super admin unless DO_COLO_ECHO is exactly on, and wakes no object', async () => {
    for (const v of [undefined, 'off', 'true']) {
      vi.stubEnv('DO_COLO_ECHO', v);
      expect((await get('super_admin')).status, String(v)).toBe(404);
    }
    expect(asked).toEqual([]);
  });
  it('refuses no sign-in, a merchant, and a super admin without MFA, also while it is on', async () => {
    vi.stubEnv('DO_COLO_ECHO', 'on');
    expect((await get()).status).toBe(401);
    expect((await get('store_owner')).status).toBe(403);
    expect((await get('super_admin', 'no')).status).toBe(403);
    expect(asked).toEqual([]);
  });
  it('answers location codes and times only', async () => {
    vi.stubEnv('DO_COLO_ECHO', 'on');
    const res = await get('super_admin');
    expect(res.status).toBe(200);
    expect(res.body.data.worker).toBe('CAI');
    expect(res.body.data.instances).toHaveLength(37);
    for (const i of res.body.data.instances)
      expect(Object.keys(i).sort()).toEqual(['colo', 'name', 'rttMs', 'shard']);
  });
  it('is mounted before the admin catch-all', () => {
    const idx = read('apps/api/src/routes/index.ts');
    expect(idx.indexOf("router.use('/admin', adminDoColoRoutes)")).toBeGreaterThan(0);
    expect(idx.indexOf("router.use('/admin', adminDoColoRoutes)")).toBeLessThan(
      idx.indexOf("router.use('/admin', tenantContext, adminRoutes")
    );
  });
});
