/**
 * The audit writer keeps a caller's fields under `details`, so a user erasure left the person's own e-mail there. Only that goes:
 * another person's address, before / after / reason / note (AUDIT-META-KEEP-1) and everyone else's rows stay as written.
 * Real platform D1 schema over node:sqlite; rows are written before the erasure, as they exist in the log.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { erasePlatformSubject, type D1Like } from '../../apps/api/src/cf/erasure/platform-subject';

const ROOT = path.resolve(__dirname, '../..');
function platform(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const dir = path.join(ROOT, 'packages/cf-schema/migrations/platform');
  for (const f of fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.sql'))
    .sort())
    db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  return db;
}
function d1Of(db: DatabaseSync): D1Like {
  const stmt = (sql: string) => ({
    bind: (...v: unknown[]) => {
      const run = () => ({
        meta: { changes: Number(db.prepare(sql).run(...(v as never[])).changes) },
      });
      return {
        all: async () => ({ results: db.prepare(sql).all(...(v as never[])) as never[] }),
        first: async () => (db.prepare(sql).get(...(v as never[])) as never) ?? null,
        run: async () => run(),
        _run: run,
      };
    },
  });
  return {
    prepare: stmt,
    batch: async stmts =>
      (stmts as Array<{ _run(): { meta: { changes: number } } }>).map(s => s._run()),
  };
}

const OWN = 'Mona@Example.com';
const OTHER = 'sara@example.com';
function seed(db: DatabaseSync, id: string, actor: string | null, target: string, details: object) {
  db.prepare(
    'INSERT INTO platform_audit_log (id, actor_id, action, target_type, target_id, store_id, meta, created_at) VALUES (?,?,?,?,?,?,?,?)'
  ).run(
    id,
    actor,
    'x',
    'user',
    target,
    null,
    JSON.stringify({ details, ipAddress: '1.2.3.4', userAgent: 'ua' }),
    1
  );
}
const details = (db: DatabaseSync, id: string) =>
  (
    JSON.parse(
      String(
        (db.prepare('SELECT meta FROM platform_audit_log WHERE id = ?').get(id) as { meta: string })
          .meta
      )
    ) as { details: unknown }
  ).details;

describe("a user erasure removes the person's own e-mail under details", () => {
  it('takes it from every key writers use, on rows the person acted on or was the target of', async () => {
    const db = platform();
    seed(db, 'signup', 'u-1', 'u-1', { email: OWN.toLowerCase(), plan: 'free' });
    seed(db, 'admin', 'u-9', 'u-1', { staffEmail: OWN, to: OWN, role: 'staff' });
    await erasePlatformSubject(d1Of(db), { userId: 'u-1', email: OWN });
    expect(details(db, 'signup')).toEqual({ plan: 'free' });
    expect(details(db, 'admin')).toEqual({ role: 'staff' });
  });

  it("keeps another person's address, the audit evidence and rows that are not theirs", async () => {
    const db = platform();
    const evidence = {
      email: OTHER,
      before: { email: OWN },
      after: { email: OWN },
      reason: OWN,
      note: OWN,
    };
    seed(db, 'acted-on-other', 'u-1', 'u-2', evidence);
    seed(db, 'not-theirs', 'u-9', 'u-2', { email: OWN });
    seed(db, 'no-address', 'u-1', 'u-1', { sessionsRevoked: true });
    await erasePlatformSubject(d1Of(db), { userId: 'u-1', email: OWN });
    expect(details(db, 'acted-on-other')).toEqual(evidence);
    expect(details(db, 'not-theirs')).toEqual({ email: OWN });
    expect(details(db, 'no-address')).toEqual({ sessionsRevoked: true });
  });
});

// PRIVACY-DELETE-1222: e-mail, phone, name, IP and browser go from lines about the person and from failed sign-ins.
describe('lines about the erased person and their failed sign-ins', () => {
  const who = {
    email: OWN,
    staffEmail: OWN,
    targetEmail: OWN,
    phone: '+201',
    name: 'Mona',
    ip: '1',
    userAgent: 'u',
  };
  const happened = { reason: 'asked', note: 'n', from: 'staff', to: 'admin' };

  it('strips the identifiers under details, before and after, and keeps what happened', async () => {
    const db = platform();
    const change = { ...who, before: { ...who, role: 'a' }, after: { ...who, role: 'b' } };
    seed(db, 'about', 'u-9', 'u-1', { ...change, ...happened });
    seed(db, 'about-other', 'u-1', 'u-2', change);
    await erasePlatformSubject(d1Of(db), { userId: 'u-1', email: OWN });
    expect(details(db, 'about')).toEqual({
      before: { role: 'a' },
      after: { role: 'b' },
      ...happened,
    });
    // they only acted on this one: it is about somebody else (their own address still goes)
    expect(details(db, 'about-other')).toEqual({
      targetEmail: OWN,
      phone: '+201',
      name: 'Mona',
      ip: '1',
      userAgent: 'u',
      before: { ...who, role: 'a' },
      after: { ...who, role: 'b' },
    });
  });

  it('cleans failed sign-ins with their address, and nobody else’s', async () => {
    const db = platform();
    const attempt = (id: string, action: string, email: string) => {
      seed(db, id, null, '', { email, reason: 'bad password' });
      db.prepare('UPDATE platform_audit_log SET action = ?, target_id = NULL WHERE id = ?').run(
        action,
        id
      );
    };
    attempt('route', 'user.login.failed', OWN.toLowerCase());
    attempt('lockout', 'LOGIN_FAILED', OWN);
    // the same shape, written on success and at sign-up
    const signedIn = ['LOGIN_SUCCESS', 'user.register', 'merchant.signup'];
    for (const action of signedIn) attempt(action, action, OWN);
    attempt('stranger', 'user.login.failed', OTHER);
    await erasePlatformSubject(d1Of(db), { userId: 'u-1', email: OWN });
    const meta = (id: string) =>
      JSON.parse(
        String(
          (
            db.prepare('SELECT meta FROM platform_audit_log WHERE id = ?').get(id) as {
              meta: string;
            }
          ).meta
        )
      ) as unknown;
    expect(meta('route')).toEqual({ details: { reason: 'bad password' } });
    expect(meta('lockout')).toEqual({ details: { reason: 'bad password' } });
    for (const action of signedIn)
      expect(meta(action)).toEqual({ details: { reason: 'bad password' } });
    expect(meta('stranger')).toEqual({
      details: { email: OTHER, reason: 'bad password' },
      ipAddress: '1.2.3.4',
      userAgent: 'ua',
    });
  });
});

describe('the row written after an erasure does not put the address back', () => {
  it('no user.deleted audit call carries an e-mail', () => {
    const routes = fs.readFileSync(path.join(ROOT, 'apps/api/src/routes/admin.routes.ts'), 'utf8');
    const calls = routes.split("action: 'user.deleted'").slice(1);
    expect(calls.length).toBeGreaterThanOrEqual(4);
    for (const call of calls)
      expect(call.slice(0, call.indexOf('userAgent'))).not.toMatch(/email:/);
  });
});

// Row 4157: an invitation or a new store names the person's address on a line somebody else wrote, about a store.
describe('lines others wrote that name the erased address', () => {
  const line = (db: DatabaseSync, id: string, action: string, d: object) => {
    seed(db, id, 'u-9', 'store-1', d);
    db.prepare('UPDATE platform_audit_log SET action = ? WHERE id = ?').run(action, id);
  };
  const meta = (db: DatabaseSync, id: string) =>
    db
      .prepare('SELECT actor_id, action, target_id, meta FROM platform_audit_log WHERE id = ?')
      .get(id);

  it('takes that address only, and keeps who did what to which store', async () => {
    const db = platform();
    line(db, 'invited', 'staff.invited', { storeId: 'store-1', staffEmail: OWN.toLowerCase() });
    line(db, 'added', 'staff.added', { storeId: 'store-1', staffUserId: 'u-1', staffEmail: OWN });
    line(db, 'provisioned', 'store.provisioned', { storeName: 'Shop', ownerEmail: OWN });
    line(db, 'other', 'staff.invited', { storeId: 'store-1', staffEmail: OTHER });
    await erasePlatformSubject(d1Of(db), { userId: 'u-1', email: OWN });
    expect(details(db, 'invited')).toEqual({ storeId: 'store-1' });
    expect(details(db, 'added')).toEqual({ storeId: 'store-1', staffUserId: 'u-1' });
    expect(details(db, 'provisioned')).toEqual({ storeName: 'Shop' });
    expect(details(db, 'other')).toEqual({ storeId: 'store-1', staffEmail: OTHER });
    // the inviter's own address and browser stay on their line
    expect(meta(db, 'invited')).toMatchObject({
      actor_id: 'u-9',
      action: 'staff.invited',
      target_id: 'store-1',
      meta: expect.stringContaining('1.2.3.4'),
    });
  });
});
