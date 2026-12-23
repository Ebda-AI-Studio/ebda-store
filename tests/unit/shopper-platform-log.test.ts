/**
 * SHOPPER-LOGS-ERASE-1222, the platform half: closing a shopper account clears their address, browser and identifiers from
 * the platform log, for rows written before AND after. The table is a real SQLite table; the services' own SQL runs.
 */
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: null as unknown as import('node:sqlite').DatabaseSync }));

vi.mock('../../apps/api/src/cf/bindings', () => ({
  cfBindings: () => ({ PLATFORM_DB: {} }),
  cfWaitUntil: () => undefined,
}));
vi.mock('../../apps/api/src/services/platform/billing-d1', () => ({
  d1All: async (sql: string, ...p: never[]) => h.db.prepare(sql).all(...p),
  d1Run: async (sql: string, ...p: never[]) => Number(h.db.prepare(sql).run(...p).changes),
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: async () => undefined }));

import { deliverAuditRow, type AuditRow } from '../../apps/api/src/services/audit-sink';
import {
  eraseShopperPlatformLog,
  markShopperSignInLines,
  SHOPPER_LOG_BATCH,
  SHOPPER_LOG_ROUNDS,
} from '../../apps/api/src/services/shopper-platform-log';

const META = {
  details: { amount: 100, email: 'a@x.co', after: { fullName: 'A B', total: 100 } },
  ipAddress: '192.0.2.7',
  userAgent: 'UA',
};
const CLEAN = { details: { amount: 100, after: { total: 100 } } };

const add = (id: string, actor: string | null, meta: unknown = META) =>
  h.db
    .prepare(
      `INSERT INTO platform_audit_log (id, actor_id, action, target_type, target_id, store_id, meta, created_at)
       VALUES (?, ?, 'payment.created', 'order', 'o1', NULL, ?, 1)`
    )
    .run(id, actor, JSON.stringify(meta));
const meta = (id: string) =>
  JSON.parse(
    (h.db.prepare('SELECT meta FROM platform_audit_log WHERE id = ?').get(id) as { meta: string })
      .meta
  );
const late: AuditRow = {
  id: 'late',
  createdAt: 2,
  action: 'user.account.erased',
  userId: 'shopper',
  resourceType: 'user',
  resourceId: 'shopper',
  details: META.details,
  ip: META.ipAddress,
  userAgent: META.userAgent,
};

beforeEach(() => {
  h.db = new DatabaseSync(':memory:');
  h.db.exec(
    `CREATE TABLE platform_audit_log (id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, target_type TEXT,
       target_id TEXT, store_id TEXT, meta TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta)), created_at INTEGER NOT NULL)`
  );
});

describe("the platform log after a shopper's account is closed", () => {
  it("clears the shopper's own rows and keeps what happened", async () => {
    add('mine', 'shopper');
    await eraseShopperPlatformLog('shopper');
    expect(meta('mine')).toEqual(CLEAN);
    const row = h.db.prepare(
      "SELECT actor_id, action, target_id FROM platform_audit_log WHERE id = 'mine'"
    );
    expect(row.get()).toEqual({ actor_id: 'shopper', action: 'payment.created', target_id: 'o1' });
  });

  it("never touches a staff row, another person's or an unnamed one", async () => {
    add('staff', 'merchant');
    add('other', 'shopper-2');
    add('nobody', null);
    await eraseShopperPlatformLog('shopper');
    for (const id of ['staff', 'other', 'nobody']) expect(meta(id)).toEqual(META);
  });

  it("keeps the admin's address when an admin acted as the shopper", async () => {
    add('acted', 'shopper', { ...META, details: { ...META.details, impersonatedBy: 'admin-1' } });
    await eraseShopperPlatformLog('shopper');
    expect(meta('acted')).toEqual({
      details: { ...CLEAN.details, impersonatedBy: 'admin-1' },
      ipAddress: '192.0.2.7',
      userAgent: 'UA',
    });
  });

  it('cleans a row written after the closure, and leaves others written then as they are', async () => {
    await eraseShopperPlatformLog('shopper');
    await deliverAuditRow(late, ['d1']);
    await deliverAuditRow({ ...late, id: 'theirs', userId: 'shopper-2' }, ['d1']);
    expect(meta('late')).toEqual(CLEAN);
    expect(meta('theirs')).toEqual(META);
  });

  it('does a bounded amount per run, fails when rows are left, and finishes when run again', async () => {
    const most = SHOPPER_LOG_BATCH * SHOPPER_LOG_ROUNDS;
    for (let i = 0; i <= most; i++) add(`r${i}`, 'shopper');
    await expect(eraseShopperPlatformLog('shopper')).rejects.toThrow('rows left');
    await eraseShopperPlatformLog('shopper');
    await eraseShopperPlatformLog('shopper');
    const left = h.db
      .prepare("SELECT COUNT(*) AS n FROM platform_audit_log WHERE meta LIKE '%192.0.2.7%'")
      .get() as { n: number };
    expect(left.n).toBe(0);
  });
});

// Row 4157: a sign-in line has nobody on it and holds the lockout key `<storeId>:<email>`.
describe("a closed shopper's sign-in lines, written before the closure", () => {
  const signIn = (id: string, action: string, email: string) => {
    add(id, null, { ...META, details: { email } });
    h.db
      .prepare('UPDATE platform_audit_log SET action = ?, target_id = NULL WHERE id = ?')
      .run(action, id);
  };
  const row = (id: string) =>
    h.db.prepare('SELECT action, created_at FROM platform_audit_log WHERE id = ?').get(id);

  it('lose the address and browser, and keep what happened and when', async () => {
    signIn('failed', 'LOGIN_FAILED', 's1:A@x.co');
    signIn('ok', 'LOGIN_SUCCESS', 's1:a@x.co');
    await markShopperSignInLines('shopper', 's1:a@x.co');
    await eraseShopperPlatformLog('shopper');
    for (const id of ['failed', 'ok']) expect(meta(id)).toEqual({ details: {} });
    expect(row('failed')).toEqual({ action: 'LOGIN_FAILED', created_at: 1 });
  });

  it('leaves the same address at another store, without a store, and other shoppers', async () => {
    const kept = ['s2:a@x.co', 'a@x.co', 's1:b@x.co'];
    for (const email of kept) signIn(email, 'LOGIN_FAILED', email);
    await markShopperSignInLines('shopper', 's1:a@x.co');
    await eraseShopperPlatformLog('shopper');
    for (const email of kept) expect(meta(email)).toEqual({ ...META, details: { email } });
  });

  it('removes nothing by marking alone, so a refused closure loses nothing', async () => {
    signIn('failed', 'LOGIN_FAILED', 's1:a@x.co');
    await markShopperSignInLines('shopper', 's1:a@x.co');
    expect(meta('failed')).toEqual({ ...META, details: { email: 's1:a@x.co' } });
  });
});
