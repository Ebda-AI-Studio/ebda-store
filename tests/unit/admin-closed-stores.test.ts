/**
 * Super-admin "Closed stores" view (GET /admin/closed-stores): which stores are closed, who owns them, when the purge may first wipe them.
 *
 * Runs the REAL `authorize`, the real route and the real service. `authenticate` reads the role from a test header; the platform D1
 * is a real SQLite (node:sqlite) holding the production `stores` column names, so the closed-store predicate (CLOSED_STORES_WHERE_SQL,
 * shared with the purge job) is executed, not asserted by string. The identity service and the StoreDO fiscal read are the ports.
 *
 * Mutation proof: (a) replace `authorize('super_admin')` in admin-closed-stores.routes.ts with `authorize('store_admin', 'super_admin')`
 * reddens the store_admin 403 case; (b) drop `"slug" NOT LIKE '~purged~%'` from CLOSED_STORES_WHERE_SQL reddens the purged-store case;
 * (c) selecting `*`/spreading the owner account into the row reddens the no-secret-fields case; (d) deleting the route reddens all.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express, { type Express, type Request } from 'express';
import request from 'supertest';
import { DatabaseSync } from 'node:sqlite';

const DAY = 86_400_000;
const h = vi.hoisted(() => ({
  db: undefined as unknown as import('node:sqlite').DatabaseSync,
  getAccountState: vi.fn(),
  fiscalSummary: vi.fn(),
  platformRecordsLastAt: vi.fn(),
  auditLogStrict: vi.fn(),
  mfa: vi.fn(),
}));

vi.mock('@api/middleware/auth', async () => {
  const actual =
    await vi.importActual<typeof import('@api/middleware/auth')>('@api/middleware/auth');
  return {
    ...actual,
    authenticate: (req: Request, _res: unknown, next: () => void) => {
      const role = req.header('x-test-role');
      if (role) (req as Request & { user: unknown }).user = { userId: 'u-1', role };
      next();
    },
  };
});
const pass = (_req: unknown, _res: unknown, next: () => void) => next();
vi.mock('@api/middleware/require-mfa', () => ({ requireMfaEnrolled: h.mfa }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  adminReadLimiter: pass,
  auditLogStrict: h.auditLogStrict,
}));
vi.mock('@api/services/platform/billing-d1', () => ({
  d1All: async (sql: string, ...p: unknown[]) =>
    h.db.prepare(sql).all(...(p as never[])) as unknown[],
}));
vi.mock('@api/lib/identity-client', () => ({ getAccountState: h.getAccountState }));
vi.mock('@api/lib/closed-store-purge-adapters', () => ({
  closedStorePurgePorts: () => ({
    fiscalSummary: h.fiscalSummary,
    platformRecordsLastAt: h.platformRecordsLastAt,
  }),
}));

const NOW = Date.now();
let app: Express;

function seed() {
  h.db = new DatabaseSync(':memory:');
  h.db
    .exec(`CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_ar TEXT, slug TEXT NOT NULL, plan TEXT NOT NULL,
    owner_id TEXT NOT NULL, created_at INTEGER, deleted_at INTEGER, storage_backend TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'inactive',
    api_secret TEXT)`);
  const ins = h.db.prepare(
    `INSERT INTO stores (id,name,name_ar,slug,plan,owner_id,created_at,deleted_at,storage_backend,api_secret) VALUES (?,?,?,?,?,?,?,?,?,?)`
  );
  ins.run(
    's-closed',
    'Closed Shop',
    'متجر مغلق',
    'closed-shop',
    'starter',
    'o-1',
    NOW - 400 * DAY,
    NOW - 10 * DAY,
    'do',
    'SECRET-ROW'
  );
  ins.run(
    's-purged',
    '[purged]',
    null,
    '~purged~s-purged',
    'starter',
    'o-2',
    NOW - 900 * DAY,
    NOW - 800 * DAY,
    'do',
    null
  );
  ins.run(
    's-live',
    'Live Shop',
    null,
    'live-shop',
    'starter',
    'o-3',
    NOW - 50 * DAY,
    null,
    'do',
    null
  );
  ins.run(
    's-pg',
    'Legacy',
    null,
    'legacy',
    'free',
    'o-4',
    NOW - 50 * DAY,
    NOW - 5 * DAY,
    'pg',
    null
  );
}

beforeAll(async () => {
  const { default: router } = await import('@api/routes/admin-closed-stores.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  app = express();
  app.use('/admin', router);
  app.use(errorHandler);
});

beforeEach(() => {
  vi.clearAllMocks();
  h.mfa.mockImplementation(pass);
  seed();
  h.getAccountState.mockResolvedValue({
    id: 'o-1',
    email: 'owner@example.com',
    firstName: 'Mona',
    lastName: 'Adel',
    phone: '+201000000000',
    passwordHash: 'HASH',
    mfaSecret: 'TOTP',
    emailVerified: true,
  });
  h.fiscalSummary.mockResolvedValue({ count: 0, lastIssuedAt: null });
  h.platformRecordsLastAt.mockResolvedValue(null);
});

describe('GET /admin/closed-stores', () => {
  it('refuses an anonymous caller and a store_admin; nothing is read', async () => {
    expect((await request(app).get('/admin/closed-stores')).status).toBe(401);
    for (const role of ['store_admin', 'staff', 'customer']) {
      const res = await request(app).get('/admin/closed-stores').set('x-test-role', role);
      expect(res.status).toBe(403);
    }
    expect(h.auditLogStrict).not.toHaveBeenCalled();
    expect(h.getAccountState).not.toHaveBeenCalled();
  });

  it('asks a super_admin for the second step first; without it nothing is read', async () => {
    h.mfa.mockImplementation((_req: unknown, res: express.Response) => res.status(403).end());
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.status).toBe(403);
    expect(h.auditLogStrict).not.toHaveBeenCalled();
    expect(h.getAccountState).not.toHaveBeenCalled();
  });

  it('gives a super_admin the closed store with owner contact and the purge date (90 days after closure, no fiscal record)', async () => {
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const stores = res.body.data.stores;
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({
      id: 's-closed',
      name: 'Closed Shop',
      nameAr: 'متجر مغلق',
      slug: 'closed-shop',
      plan: 'starter',
      owner: { name: 'Mona Adel', email: 'owner@example.com', phone: '+201000000000' },
      ownerLookup: 'ok',
      purgeDue: false,
    });
    expect(Date.parse(stores[0].closedAt)).toBe(NOW - 10 * DAY);
    expect(Date.parse(stores[0].purgeEarliestAt)).toBe(NOW - 10 * DAY + 90 * DAY);
    expect(h.getAccountState).toHaveBeenCalledWith('o-1');
  });

  it('waits 7 years after the last fiscal document when the store has one', async () => {
    const last = Date.UTC(2026, 2, 1);
    h.fiscalSummary.mockResolvedValue({ count: 4, lastIssuedAt: last });
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.body.data.stores[0].purgeEarliestAt).toBe(
      new Date(Date.UTC(2033, 2, 1)).toISOString()
    );
  });

  it('excludes a ~purged~ store, a live store and a legacy pg store', async () => {
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.body.data.stores.map((s: { id: string }) => s.id)).toEqual(['s-closed']);
  });

  it('leaks no secret: not the owner hash/MFA secret, not a store column outside the named ones', async () => {
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    const body = JSON.stringify(res.body);
    for (const secret of [
      'HASH',
      'TOTP',
      'SECRET-ROW',
      'passwordHash',
      'mfaSecret',
      'api_secret',
      'apiSecret',
    ])
      expect(body).not.toContain(secret);
    expect(Object.keys(res.body.data.stores[0]).sort()).toEqual(
      [
        'closedAt',
        'createdAt',
        'id',
        'name',
        'nameAr',
        'owner',
        'ownerLookup',
        'plan',
        'purgeDue',
        'purgeEarliestAt',
        'slug',
      ].sort()
    );
    expect(Object.keys(res.body.data.stores[0].owner).sort()).toEqual(['email', 'name', 'phone']);
  });

  it("never writes the owner's name, email or phone to a log, also when a later read fails", async () => {
    const { default: logger } = await import('@api/lib/logger');
    const spies = [
      ...(['info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(logger, m)),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m)),
    ];
    h.fiscalSummary.mockRejectedValue(new Error('do down'));
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.body.data.stores[0].owner.email).toBe('owner@example.com');
    const logged = JSON.stringify(spies.flatMap(s => s.mock.calls));
    for (const pii of ['owner@example.com', '+201000000000', 'Mona'])
      expect(logged).not.toContain(pii);
    spies.forEach(s => s.mockRestore());
  });

  it('records each opening with who and how many, and nothing about an owner', async () => {
    await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(h.auditLogStrict).toHaveBeenCalledTimes(2);
    expect(h.auditLogStrict.mock.calls[0]![0]).toMatchObject({
      action: 'platform.closed_stores.viewed',
      userId: 'u-1',
      details: { page: 1, shown: 1 },
    });
    const recorded = JSON.stringify(h.auditLogStrict.mock.calls);
    for (const pii of ['owner@example.com', '+201000000000', 'Mona'])
      expect(recorded).not.toContain(pii);
  });

  it('gives no owner data when the opening cannot be recorded', async () => {
    h.auditLogStrict.mockRejectedValueOnce(new Error('audit down'));
    const res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('owner@example.com');
  });

  it('pages 20 at a time, nearest purge first: one held 7 years for tax records is last', async () => {
    const ins = h.db.prepare(
      `INSERT INTO stores (id,name,slug,plan,owner_id,deleted_at,storage_backend) VALUES (?,?,?,'starter','o-1',?,'do')`
    );
    for (let n = 0; n < 20; n++) ins.run(`n-${n}`, 'N', `n-${n}`, NOW - DAY);
    ins.run('tax', 'Tax', 'tax', NOW - 80 * DAY);
    h.fiscalSummary.mockImplementation(async (id: string) =>
      id === 'tax' ? { count: 1, lastIssuedAt: NOW - 81 * DAY } : { count: 0, lastIssuedAt: null }
    );
    const get = (q: string) =>
      request(app).get(`/admin/closed-stores${q}`).set('x-test-role', 'super_admin');
    const first = (await get('')).body.data;
    expect(first).toMatchObject({ total: 22, page: 1, pageSize: 20 });
    expect(first.stores).toHaveLength(20);
    expect(first.stores[0].id).toBe('s-closed');
    expect(h.getAccountState).toHaveBeenCalledTimes(20);
    const second = (await get('?page=2')).body.data.stores.map((s: { id: string }) => s.id);
    expect(second).toHaveLength(2);
    expect(second[1]).toBe('tax');
    expect((await get('?page=0')).status).toBe(400);
  });

  it('degrades per store: an erased owner is "gone", an unreachable identity service is "unavailable", an unreadable fiscal record gives no date', async () => {
    h.getAccountState.mockResolvedValue({
      email: 'x@anonymized.local',
      firstName: '',
      lastName: '',
      phone: null,
    });
    let res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.body.data.stores[0]).toMatchObject({ owner: null, ownerLookup: 'gone' });
    h.getAccountState.mockRejectedValue(new Error('identity down'));
    h.fiscalSummary.mockRejectedValue(new Error('do down'));
    res = await request(app).get('/admin/closed-stores').set('x-test-role', 'super_admin');
    expect(res.status).toBe(200);
    expect(res.body.data.stores[0]).toMatchObject({
      owner: null,
      ownerLookup: 'unavailable',
      purgeEarliestAt: null,
      purgeDue: null,
    });
  });
});
