/**
 * Re-applying a parked audit row: found, written once and only once, the outcome named, the file never deleted. The platform
 * table is a real SQLite table (the service's own SQL runs); the store's Durable Object is a map that refuses a second row with
 * the same id (P2002), as the real one does. Rows that already exist are the main case, not an extra.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  db: null as unknown as import('node:sqlite').DatabaseSync,
  files: new Map<string, string>(),
  bucketCalls: [] as string[],
  storeRows: new Map<string, Record<string, unknown>>(),
  creates: 0,
  storeClosed: false,
  onDo: true,
  logged: [] as unknown[],
  audited: [] as Array<Record<string, unknown>>,
  homeUnknown: false,
}));

vi.mock('../../apps/api/src/cf/bindings', () => ({
  cfBindings: () => ({
    PLATFORM_DB: {},
    STORE_BACKUPS: {
      get: async (k: string) => {
        h.bucketCalls.push('get');
        const v = h.files.get(k);
        return v === undefined ? null : { text: async () => v };
      },
      list: async (o: { prefix: string; cursor?: string; limit?: number }) => {
        h.bucketCalls.push('list');
        const all = [...h.files.keys()].filter(k => k.startsWith(o.prefix)).sort();
        const from = Number(o.cursor ?? 0);
        const to = from + (o.limit ?? 1000);
        return {
          objects: all.slice(from, to).map(key => ({ key })),
          truncated: to < all.length,
          cursor: String(to),
        };
      },
      put: async () => void h.bucketCalls.push('put'),
      delete: async () => void h.bucketCalls.push('delete'),
    },
  }),
  cfWaitUntil: () => undefined,
}));
vi.mock('../../apps/api/src/services/platform/billing-d1', () => ({
  d1All: async (sql: string, ...p: never[]) => h.db.prepare(sql).all(...p),
  d1Run: async (sql: string, ...p: never[]) => Number(h.db.prepare(sql).run(...p).changes),
}));
vi.mock('../../apps/api/src/services/platform/cutover', () => ({
  auditStoreLessOnD1: async () => true,
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: async () => undefined }));
vi.mock('../../apps/api/src/lib/logger', () => {
  const log = (...a: unknown[]) => void h.logged.push(a);
  return { default: { info: log, warn: log, error: log, debug: log } };
});
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeRepo: async () => ({ money: { scrubErasedShopperLog: async () => ({ scrubbed: 0 }) } }),
  storeWritesToDo: async () => {
    if (h.homeUnknown) throw new Error('store not found');
    return h.onDo;
  },
  storeDb: async () => ({
    auditLog: {
      findFirst: async (a: { where: { id: string } }) => h.storeRows.get(a.where.id) ?? null,
    },
  }),
  storeWriter: async () => ({
    auditLog: {
      create: async (a: { data: Record<string, unknown> }) => {
        if (h.storeClosed) throw Object.assign(new Error('store closed'), { code: 'STORE_CLOSED' });
        const id = String(a.data.id);
        if (h.storeRows.has(id)) throw Object.assign(new Error('unique'), { code: 'P2002' });
        h.creates++;
        h.storeRows.set(id, a.data);
      },
    },
    $proc: async () => undefined,
  }),
}));
vi.mock('../../apps/api/src/middleware/auth', async original => ({
  ...(await original<typeof import('../../apps/api/src/middleware/auth')>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    const role = req.get('x-test-role');
    if (role) req.user = { userId: 'admin-1', role } as never;
    next(role ? undefined : new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
  },
}));
// The MFA lookup needs the identity service: this stands in for it, so only the ORDER of the chain is proven here.
vi.mock('../../apps/api/src/middleware/require-mfa', () => ({
  requireMfaEnrolled: (req: Request, _res: Response, next: NextFunction) =>
    next(
      req.get('x-test-mfa') === 'no' ? new AppError(403, 'MFA_REQUIRED', 'MFA required') : undefined
    ),
}));
vi.mock('../../apps/api/src/middleware/security', async original => ({
  ...(await original<typeof import('../../apps/api/src/middleware/security')>()),
  auditLog: async (e: Record<string, unknown>) => void h.audited.push(e),
}));

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AppError, errorHandler } from '../../apps/api/src/middleware/error-handler';
import {
  reapplyParkedAuditRows,
  AUDIT_REAPPLY_MAX_AGE_DAYS,
  AUDIT_REAPPLY_PAGE,
} from '../../apps/api/src/services/audit-reapply';
import { adminAuditReapplyRoutes } from '../../apps/api/src/routes/admin-audit-reapply.routes';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 86_400_000;
const PARKED_AT = Date.now() - 2 * DAY;
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: ID(n),
  action: 'staff.removed',
  userId: 'user-1',
  storeId: 'store-1',
  resourceType: 'staff',
  resourceId: 'r1',
  details: { note: 'private words' },
  ip: '203.0.113.9',
  userAgent: 'Secret Browser',
  createdAt: PARKED_AT,
  ...over,
});
const park = (r: { id: string }) =>
  h.files.set(`audit-dead-letter/${r.id}.json`, JSON.stringify(r));
const platformRows = () =>
  h.db.prepare('SELECT * FROM platform_audit_log ORDER BY id').all() as Array<
    Record<string, unknown>
  >;
const addPlatformRow = (id: string, action: string, type: string, target: string | null = null) =>
  h.db
    .prepare(
      `INSERT INTO platform_audit_log (id, actor_id, action, target_type, target_id, store_id, meta, created_at)
       VALUES (?, NULL, ?, ?, ?, NULL, '{}', 1)`
    )
    .run(id, action, type, target);

beforeEach(() => {
  h.db = new DatabaseSync(':memory:');
  h.db.exec(
    `CREATE TABLE platform_audit_log (id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, target_type TEXT,
     target_id TEXT, store_id TEXT, meta TEXT, created_at INTEGER NOT NULL);
     CREATE TABLE stores (id TEXT PRIMARY KEY, deleted_at INTEGER);
     INSERT INTO stores (id, deleted_at) VALUES ('store-1', NULL), ('store-gone', 5);`
  );
  h.files.clear();
  h.storeRows.clear();
  h.bucketCalls.length = 0;
  h.logged.length = 0;
  h.creates = 0;
  h.storeClosed = false;
  h.onDo = true;
  h.homeUnknown = false;
  h.audited.length = 0;
});

describe('re-apply parked audit rows', () => {
  it('a dry run names the row and writes nothing', async () => {
    park(row(1));
    const r = await reapplyParkedAuditRows({ apply: false });
    expect(r.items).toEqual([
      {
        id: ID(1),
        action: 'staff.removed',
        storeId: 'store-1',
        outcome: 'would_apply',
        homes: ['do'],
        failedHomes: [],
      },
    ]);
    expect(h.creates).toBe(0);
    expect(platformRows()).toHaveLength(0);
  });

  it('applies a store row once: the second run finds it there and writes nothing', async () => {
    park(row(1));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('applied');
    expect(h.storeRows.get(ID(1))).toMatchObject({ action: 'staff.removed', userId: 'user-1' });
    expect((h.storeRows.get(ID(1))!.createdAt as Date).getTime()).toBe(PARKED_AT);
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('already_there');
    expect(h.creates).toBe(1);
  });

  it('a store-less row goes to the platform table once, with its own time', async () => {
    park(row(2, { storeId: null, action: 'login.failed', resourceType: 'user' }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0]).toMatchObject({
      outcome: 'applied',
      homes: ['d1'],
    });
    await reapplyParkedAuditRows({ apply: true });
    expect(platformRows()).toHaveLength(1);
    expect(platformRows()[0]).toMatchObject({ id: ID(2), created_at: PARKED_AT });
  });

  it('two runs at the same moment still leave one row', async () => {
    park(row(3));
    park(row(4, { storeId: null }));
    await Promise.all([
      reapplyParkedAuditRows({ apply: true }),
      reapplyParkedAuditRows({ apply: true }),
    ]);
    expect(h.creates).toBe(1);
    expect(platformRows()).toHaveLength(1);
  });

  it('a row that is already in the store (a late original) is left exactly as it is', async () => {
    const existing = { id: ID(5), action: 'staff.removed', resourceType: 'staff', userId: null };
    h.storeRows.set(ID(5), existing);
    park(row(5));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('already_there');
    expect(h.storeRows.get(ID(5))).toBe(existing);
    expect(h.creates).toBe(0);
  });

  it('an impersonated row that reached only one of its two homes gets only the missing one', async () => {
    h.storeRows.set(ID(6), { id: ID(6), action: 'staff.removed', resourceType: 'staff' });
    park(row(6, { details: { impersonatedBy: 'admin-9' } }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0]).toMatchObject({
      outcome: 'applied',
      homes: ['d1'],
    });
    expect(h.creates).toBe(0);
    expect(platformRows().map(r => r.id)).toEqual([ID(6)]);
  });

  it('another row under the same id is a conflict and is not touched', async () => {
    addPlatformRow(ID(7), 'plan.changed', 'plan');
    park(row(7, { storeId: null }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('conflict');
    expect(platformRows()).toHaveLength(1);
    expect(platformRows()[0].action).toBe('plan.changed');
  });

  const PERSONAL = {
    email: 'mona@example.com',
    phone: '01000000000',
    plan: 'growth',
    before: { name: 'Mona', role: 'staff' },
    impersonatedBy: 'admin-9',
  };
  const TRACES = ['mona@example.com', '01000000000', 'Mona', '203.0.113.9', 'Secret Browser'];

  it('someone erased since then gets nothing back, in either home: no id, IP, browser or details', async () => {
    addPlatformRow(ID(80), 'audit.user_erased', 'user', 'user-1');
    park(row(8, { details: PERSONAL }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0]).toMatchObject({
      outcome: 'applied',
      homes: ['do', 'd1'],
    });
    const platform = platformRows().find(r => r.id === ID(8))!;
    const store = h.storeRows.get(ID(8))!;
    expect(platform.actor_id).toBeNull();
    expect(store).toMatchObject({ userId: null, ipAddress: null, userAgent: null });
    for (const t of [...TRACES, 'user-1']) {
      expect(JSON.stringify(platform)).not.toContain(t);
      expect(JSON.stringify(store)).not.toContain(t);
    }
    // the evidence of what happened stays, as on every other erased row
    expect(store.details).toEqual({
      plan: 'growth',
      before: { role: 'staff' },
      impersonatedBy: 'admin-9',
    });
  });

  it('a row ABOUT an erased person loses the same traces and keeps who did it', async () => {
    addPlatformRow(ID(81), 'audit.user_erased', 'user', 'erased-target');
    park(row(18, { resourceId: 'erased-target', details: PERSONAL }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('applied');
    for (const written of [platformRows().find(r => r.id === ID(18)), h.storeRows.get(ID(18))])
      for (const t of TRACES) expect(JSON.stringify(written)).not.toContain(t);
    expect(h.storeRows.get(ID(18))).toMatchObject({ userId: 'user-1' });
  });

  it('nobody erased: the row is written whole', async () => {
    park(row(19, { details: PERSONAL }));
    await reapplyParkedAuditRows({ apply: true });
    expect(h.storeRows.get(ID(19))).toMatchObject({ details: PERSONAL, ipAddress: '203.0.113.9' });
  });

  it('a closed store does not keep the platform copy from landing, and the store is named as refusing', async () => {
    h.storeClosed = true;
    park(row(14, { details: { impersonatedBy: 'admin-9' } }));
    const first = await reapplyParkedAuditRows({ apply: true });
    expect(first.items[0]).toMatchObject({
      outcome: 'partly_applied',
      homes: ['d1'],
      failedHomes: ['do'],
    });
    expect(platformRows().map(r => r.id)).toEqual([ID(14)]);
    const again = await reapplyParkedAuditRows({ apply: true });
    expect(again.items[0]).toMatchObject({ outcome: 'failed', homes: [], failedHomes: ['do'] });
    expect(platformRows()).toHaveLength(1);
  });

  it('a deleted or unknown store gets nothing back in either home, whatever its own state answers', async () => {
    const details = { ...PERSONAL, impersonatedBy: 'admin-9' };
    park(row(21, { storeId: 'store-gone', details }));
    park(row(22, { storeId: 'store-never-heard-of', details }));
    for (const state of [{}, { storeClosed: true }, { homeUnknown: true }]) {
      Object.assign(h, { storeClosed: false, homeUnknown: false }, state);
      const r = await reapplyParkedAuditRows({ apply: true });
      expect(r.items.map(i => i.outcome)).toEqual(['store_deleted', 'store_deleted']);
    }
    expect(platformRows()).toEqual([]);
    expect(h.creates).toBe(0);
  });

  it('a directory that cannot be read writes nothing', async () => {
    h.db.exec('DROP TABLE stores');
    park(row(23, { details: PERSONAL }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('failed');
    expect(platformRows()).toEqual([]);
    expect(h.creates).toBe(0);
  });

  it('a standing store whose home cannot be decided: only the platform copy lands', async () => {
    h.homeUnknown = true;
    park(row(15, { details: { impersonatedBy: 'admin-9' } }));
    park(row(16));
    const r = await reapplyParkedAuditRows({ apply: true });
    expect(r.items.map(i => i.outcome)).toEqual(['partly_applied', 'failed']);
    expect(platformRows().map(x => x.id)).toEqual([ID(15)]);
  });

  it('refuses a row older than the audit log keeps: it may be archived already', async () => {
    park(row(17, { createdAt: Date.now() - (AUDIT_REAPPLY_MAX_AGE_DAYS + 1) * DAY }));
    expect((await reapplyParkedAuditRows({ apply: true })).items[0].outcome).toBe('too_old');
    expect(h.creates).toBe(0);
    const job = readFileSync(
      path.resolve(__dirname, '../../apps/api/src/lib/inngest/functions/audit-log-archive.ts'),
      'utf8'
    );
    expect(job).toContain(`const RETENTION_DAYS = ${AUDIT_REAPPLY_MAX_AGE_DAYS};`);
  });

  it('a closed store, a broken file and a row with no home are reported and do not stop the page', async () => {
    h.storeClosed = true;
    park(row(9));
    h.files.set(`audit-dead-letter/${ID(10)}.json`, '{not json');
    h.files.set(`audit-dead-letter/${ID(11)}.json`, JSON.stringify(row(12)));
    park(row(13, { storeId: null }));
    const r = await reapplyParkedAuditRows({ apply: true });
    expect(r.items.map(i => i.outcome)).toEqual(['failed', 'unreadable', 'unreadable', 'applied']);

    h.onDo = false;
    const none = await reapplyParkedAuditRows({ apply: true, id: ID(9) });
    expect(none.items[0].outcome).toBe('failed');
    expect(h.creates).toBe(0);
  });

  it('pages through more files than one call takes', async () => {
    for (let n = 1; n <= AUDIT_REAPPLY_PAGE + 1; n++) park(row(n));
    const first = await reapplyParkedAuditRows({ apply: true });
    expect(first.items).toHaveLength(AUDIT_REAPPLY_PAGE);
    const second = await reapplyParkedAuditRows({ apply: true, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(h.creates).toBe(AUDIT_REAPPLY_PAGE + 1);
  });

  it('never deletes or rewrites a parked file, and never logs what is in the row', async () => {
    park(row(1));
    h.storeClosed = true;
    park(row(2));
    const before = new Map(h.files);
    const r = await reapplyParkedAuditRows({ apply: true });
    expect(h.files).toEqual(before);
    expect(new Set(h.bucketCalls)).toEqual(new Set(['list', 'get']));
    const said = JSON.stringify([r, h.logged]);
    for (const secret of ['203.0.113.9', 'Secret Browser', 'private words', 'user-1'])
      expect(said).not.toContain(secret);
  });
});

describe('POST /admin/audit-dead-letter/reapply', () => {
  const app = express().use('/admin/audit-dead-letter', adminAuditReapplyRoutes).use(errorHandler);
  it('routes/index.ts mounts it on demand at the same path, with no static import', () => {
    const src = readFileSync(path.resolve(__dirname, '../../apps/api/src/routes/index.ts'), 'utf8');
    expect(src).not.toMatch(/^import [^;]*admin-audit-reapply\.routes/m);
    expect(src).toMatch(
      /'\/admin\/audit-dead-letter',\s*lazyRouter\(\(\) => import\('\.\/admin-audit-reapply\.routes\.js'\)/
    );
  });
  const post = (q = '', role?: string) => {
    const r = request(app).post(`/admin/audit-dead-letter/reapply${q}`);
    return role ? r.set('x-test-role', role) : r;
  };

  it('refuses anyone but a super admin, with nothing written', async () => {
    park(row(1));
    expect((await post('?apply=1')).status).toBe(401);
    expect((await post('?apply=1', 'store_admin')).status).toBe(403);
    expect(h.creates).toBe(0);
  });

  it('asks for MFA before anything is read or written', async () => {
    park(row(1));
    const r = await post('?apply=1', 'super_admin').set('x-test-mfa', 'no');
    expect(r.status).toBe(403);
    expect(h.bucketCalls).toEqual([]);
  });

  it('records who ran it and what came out, without the content of the rows', async () => {
    park(row(1));
    await post('?apply=1', 'super_admin');
    expect(h.audited).toHaveLength(1);
    expect(h.audited[0]).toMatchObject({
      action: 'audit_dead_letter.reapply',
      userId: 'admin-1',
      details: { apply: true, rows: [{ auditId: ID(1), outcome: 'applied' }] },
    });
    expect(JSON.stringify(h.audited[0])).not.toContain('private words');
  });

  it('only reports unless apply=1 is given', async () => {
    park(row(1));
    const dry = await post('', 'super_admin');
    expect(dry.body.data).toMatchObject({ apply: false, items: [{ outcome: 'would_apply' }] });
    expect(h.creates).toBe(0);
    const real = await post(`?apply=1&id=${ID(1)}`, 'super_admin');
    expect(real.body.data).toMatchObject({ apply: true, items: [{ outcome: 'applied' }] });
    expect(h.creates).toBe(1);
  });

  it('answers 404 for an id that is not parked', async () => {
    expect((await post(`?id=${ID(99)}`, 'super_admin')).status).toBe(404);
  });
});
