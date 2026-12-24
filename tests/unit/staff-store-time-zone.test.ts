/**
 * Register 3812: `GET /admin/stores` carries the time zone for staff: the stores they are members of, never another's, Cairo
 * for a stored value that is not a zone. This is the D1 path, the only one production can take (its Worker has no Postgres):
 * the real route, the real membership router and the real platform migrations. (Signed out: tests/integration.)
 */
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_MIGRATION_SQL } from '../helpers/platform-migrations';

vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: req.headers['x-test-user'], role: 'staff' };
    next();
  },
  authorize: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_req: any, _res: any, next: any) => next(),
  requireRecentLogin: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  auditLog: vi.fn().mockResolvedValue(undefined),
  exportLimiter: (_q: any, _s: any, n: any) => n(),
  adminReadLimiter: (_q: any, _s: any, n: any) => n(),
}));
vi.mock('@api/middleware/rbac', () => ({
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('@api/middleware/tenant-context', () => ({
  userContext: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  platformUserContext: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import adminRoutes from '@api/routes/admin.routes';
import { clearCfBindings, setCfBindings } from '@api/cf/bindings';
import { cutoverKey, resetCutoverCache } from '@api/services/platform/cutover';
import { registerPlatformRouter } from '@api/services/platform/router';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const STAFF_A = '33333333-3333-4333-8333-333333333333';
const STAFF_B = '44444444-4444-4444-8444-444444444444';

/** Two stores, one staff member each, `access` already on D1. */
function platform(zoneA: string, zoneB: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(PLATFORM_MIGRATION_SQL);
  const exec = (sql: string, v: unknown[]) =>
    /^\s*(select|with)/i.test(sql) || /returning/i.test(sql)
      ? { results: db.prepare(sql).all(...(v as never[])), meta: { changes: 0 } }
      : {
          results: [],
          meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) },
        };
  // The same D1 shape as the rig in access-d1.test.ts.
  setCfBindings({
    PLATFORM_DB: {
      prepare: (sql: string) => ({
        bind: (...v: unknown[]) => ({
          __sql: sql,
          __v: v,
          all: async () => exec(sql, v),
          run: async () => exec(sql, v),
          first: async () => exec(sql, v).results[0] ?? null,
        }),
      }),
      batch: async (stmts: Array<{ __sql: string; __v: unknown[] }>) =>
        stmts.map(s => exec(s.__sql, s.__v)),
    },
  } as never);
  for (const [store, user, zone] of [
    [A, STAFF_A, zoneA],
    [B, STAFF_B, zoneB],
  ]) {
    db.prepare(
      `INSERT INTO stores (id, name, slug, owner_id, status, timezone) VALUES (?, ?, ?, 'o', 'active', ?)`
    ).run(store, store, store, zone);
    db.prepare(`INSERT INTO store_staff (id, store_id, user_id) VALUES (?, ?, ?)`).run(
      crypto.randomUUID(),
      store,
      user
    );
  }
  db.prepare(`INSERT INTO system_settings (id, key, value) VALUES ('c1', ?, '{}')`).run(
    cutoverKey('access')
  );
}

const list = async (user: string) => {
  const app = express().use('/admin', adminRoutes);
  const res = await request(app).get('/admin/stores').set('x-test-user', user);
  expect(res.status, res.text).toBe(200);
  return (res.body.data.stores as Array<{ id: string; timezone: string }>).map(s => [
    s.id,
    s.timezone,
  ]);
};

beforeEach(() => {
  resetCutoverCache();
  clearCfBindings();
  registerPlatformRouter();
});
afterEach(() => clearCfBindings());

describe('staff store list time zone', () => {
  it("returns the staff member's own store and zone, and no other store", async () => {
    platform('Asia/Dubai', 'Asia/Riyadh');
    expect(await list(STAFF_A)).toEqual([[A, 'Asia/Dubai']]);
    expect(await list(STAFF_B)).toEqual([[B, 'Asia/Riyadh']]);
  });

  it('returns Cairo for a stored zone that is not one', async () => {
    platform('Mars/Olympus', 'Asia/Riyadh');
    expect(await list(STAFF_A)).toEqual([[A, 'Africa/Cairo']]);
  });
});
