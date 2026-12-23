// The shop's own log keeps WHAT a shopper did and WHEN after their account is closed, not where they did it from: the
// network address, the browser and any direct identifier in `details` go. Money facts and other people's rows stay.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ERASURE_LEDGER_DDL, eraseShopper, scrubErasedShopperLog } from '../src/do/erase-shopper';
import { ensureCustomerAuthSchema, eraseCustomer } from '../src/do/customer-auth';
import { ensureReceiptSchema } from '../src/do/instapay-receipts';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));

describe("the shop log after a shopper's account is closed", () => {
  it('keeps the row and the money facts, drops address, browser and identifiers, and leaves staff rows alone', () => {
    const raw = openSqlite();
    const db = nodeSyncSql(raw);
    ensureCustomerAuthSchema(db);
    ensureReceiptSchema(db);
    const add = raw.prepare(
      `INSERT INTO audit_logs (id, action, user_id, store_id, resource_type, details, ip_address, user_agent)
       VALUES (?, 'return.created', ?, 's1', 'return', ?, '192.0.2.7', 'UA')`
    );
    const details = JSON.stringify({
      newStatus: 'pending',
      email: 'a@x.co',
      phone: '0100',
      after: { fullName: 'A B', total: 100 },
    });
    add.run('mine', 'a', details);
    add.run('staff', 'm1', details);
    add.run('acted', 'a', JSON.stringify({ impersonatedBy: 'admin-1' }));
    const row = (id: string) =>
      raw
        .prepare(
          'SELECT action, user_id, ip_address, user_agent, details FROM audit_logs WHERE id = ?'
        )
        .get(id) as Record<string, string | null>;

    eraseShopper(db, {
      storeId: 's1',
      userId: 'a',
      role: 'customer',
      email: 'a@x.co',
      phone: null,
      smsPhoneKey: null,
      provenBuyerKey: null,
      actorId: 'a',
      capWindowMs: 1000,
    });

    expect(row('mine')).toMatchObject({
      action: 'return.created',
      user_id: 'a',
      ip_address: null,
      user_agent: null,
    });
    expect(JSON.parse(row('mine').details as string)).toEqual({
      newStatus: 'pending',
      after: { total: 100 },
    });
    expect(row('staff')).toMatchObject({ ip_address: '192.0.2.7', user_agent: 'UA', details });
    // an admin who acted as the shopper: the address and browser on the row are the admin's
    expect(row('acted')).toMatchObject({ ip_address: '192.0.2.7', user_agent: 'UA' });
  });
});

// A row that waited on the retry queue lands AFTER the erasure has passed it by.
describe('a shop log row written late', () => {
  const setup = () => {
    const raw = openSqlite();
    const db = nodeSyncSql(raw);
    ensureCustomerAuthSchema(db);
    db.run(ERASURE_LEDGER_DDL, []);
    raw
      .prepare(
        `INSERT INTO audit_logs (id, action, user_id, store_id, resource_type, ip_address, user_agent)
         VALUES ('late', 'order.cancelled_by_customer', 'a', 's1', 'order', '192.0.2.7', 'UA')`
      )
      .run();
    const ip = () =>
      (
        raw.prepare("SELECT ip_address AS ip FROM audit_logs WHERE id = 'late'").get() as {
          ip: unknown;
        }
      ).ip;
    return { raw, db, ip };
  };

  it('keeps its address while the shopper has not been erased', () => {
    const w = setup();
    scrubErasedShopperLog(w.db, { storeId: 's1', userId: 'a' });
    expect(w.ip()).toBe('192.0.2.7');
  });

  it('loses it while the erasure is still running', () => {
    const w = setup();
    w.raw
      .prepare(
        "INSERT INTO erasure_ledger (user_id, store_id, scope, created_at) VALUES ('a', 's1', '{}', 1)"
      )
      .run();
    scrubErasedShopperLog(w.db, { storeId: 's1', userId: 'a' });
    expect(w.ip()).toBeNull();
  });

  it('loses it after the sign-in half has erased the account', () => {
    const w = setup();
    w.raw
      .prepare(
        "INSERT INTO _cauth_users (id, email, password_hash, first_name, last_name, created_at, updated_at) VALUES ('a', 'a@x.co', 'h', 'A', 'B', 1, 1)"
      )
      .run();
    eraseCustomer(w.db, { userId: 'a' });
    scrubErasedShopperLog(w.db, { storeId: 's1', userId: 'a' });
    expect(w.ip()).toBeNull();
  });
});
