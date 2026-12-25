// A closed account and a five year old order lose the delivery address kept on the shipment and the text the shopper typed on a
// return. The rows stay: tracking, amounts and status are the store's own record. Another shopper's rows are never touched.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { eraseShopper } from '../src/do/erase-shopper';
import { ensureCustomerAuthSchema } from '../src/do/customer-auth';
import { ensureReceiptSchema } from '../src/do/instapay-receipts';
import { orderAnonymizeOp } from '../src/do/job-ops-b';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));

const NOW = 1_700_000_000_000;
const ANON = '{"anonymized":true}';
const PLACE = JSON.stringify({ name: 'Test Shopper', phone: '01000000001', line1: '1 Test St' });
const PICKUP = JSON.stringify({ name: 'Store', phone: '01000000009', line1: '9 Shop St' });

function world() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureCustomerAuthSchema(db);
  ensureReceiptSchema(db);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  // one order with one shipment and one settled return per shopper
  const order = (id: string, customerId: string, createdAt = NOW) => {
    x(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, subtotal, total, shipping_address, billing_address, created_at)
       VALUES (?, 's1', ?, ?, 'delivered', 100, 100, ?, ?, ?)`,
      id,
      customerId,
      `ORD-${id}`,
      PLACE,
      PLACE,
      createdAt
    );
    x(
      `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, pickup_address, delivery_address, cod_amount)
       VALUES (?, 's1', ?, 'manual', ?, 'delivered', ?, ?, 100)`,
      `sh-${id}`,
      id,
      `TRK-${id}`,
      PICKUP,
      PLACE
    );
    x(
      `INSERT INTO returns (id, store_id, order_id, customer_id, return_number, status, reason, reason_detail, refund_amount, customer_notes)
       VALUES (?, 's1', ?, ?, ?, 'completed', 'damaged', 'call me on 01000000001', 50, 'leave it with Test Shopper')`,
      `re-${id}`,
      id,
      customerId,
      `RET-${id}`
    );
  };
  const shipment = (id: string) =>
    raw
      .prepare(
        'SELECT delivery_address, pickup_address, tracking_number, status, cod_amount FROM shipments WHERE id = ?'
      )
      .get(`sh-${id}`);
  const ret = (id: string) =>
    raw
      .prepare(
        'SELECT reason, reason_detail, customer_notes, refund_amount, status FROM returns WHERE id = ?'
      )
      .get(`re-${id}`);
  const erase = (userId: string) =>
    eraseShopper(db, {
      storeId: 's1',
      userId,
      role: 'customer',
      email: `${userId}@x.co`,
      phone: null,
      smsPhoneKey: null,
      provenBuyerKey: null,
      actorId: userId,
      capWindowMs: 1000,
      now: NOW,
    });
  return { db, x, order, shipment, ret, erase };
}

const SHIPMENT_CLEARED = (id: string) => ({
  delivery_address: ANON,
  pickup_address: PICKUP,
  tracking_number: `TRK-${id}`,
  status: 'delivered',
  cod_amount: 100,
});
const RETURN_CLEARED = {
  reason: 'damaged',
  reason_detail: null,
  customer_notes: null,
  refund_amount: 50,
  status: 'completed',
};

describe('shipments and returns lose the person, keep the record', () => {
  it('closing an account clears them on every order of that shopper only', () => {
    const w = world();
    w.order('a1', 'a');
    w.order('a2', 'a');
    w.order('b1', 'b');
    w.erase('a');
    for (const id of ['a1', 'a2']) {
      expect(w.shipment(id)).toEqual(SHIPMENT_CLEARED(id));
      expect(w.ret(id)).toEqual(RETURN_CLEARED);
    }
    expect(w.shipment('b1')).toMatchObject({ delivery_address: PLACE });
    expect(w.ret('b1')).toMatchObject({
      reason_detail: 'call me on 01000000001',
      customer_notes: 'leave it with Test Shopper',
    });
  });

  it('a repeat finds them through the saved scope, after the orders lost their link', () => {
    const w = world();
    w.order('a1', 'a');
    w.erase('a');
    // a courier step that finished late wrote the address back between the two attempts
    w.x('UPDATE shipments SET delivery_address = ? WHERE id = ?', PLACE, 'sh-a1');
    w.erase('a');
    expect(w.shipment('a1')).toEqual(SHIPMENT_CLEARED('a1'));
  });

  it('the five year clean-up clears them with the order, and leaves a newer order alone', () => {
    const w = world();
    w.order('old', 'a', 1000);
    w.order('new', 'b', NOW);
    expect(orderAnonymizeOp(w.db, 's1', { cutoffMs: 2000, limit: 10 })).toEqual({
      anonymized: 1,
      remaining: 0,
    });
    expect(w.shipment('old')).toEqual(SHIPMENT_CLEARED('old'));
    expect(w.ret('old')).toEqual(RETURN_CLEARED);
    expect(w.shipment('new')).toMatchObject({ delivery_address: PLACE });
    expect(w.ret('new')).toMatchObject({ reason_detail: 'call me on 01000000001' });
    expect(orderAnonymizeOp(w.db, 's1', { cutoffMs: 2000, limit: 10 })).toEqual({
      anonymized: 0,
      remaining: 0,
    });
  });
});
