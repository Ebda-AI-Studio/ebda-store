// The network address of a checkout serves one purpose: the limit on open unpaid orders per address in the last 24 hours
// (checkout.ts, step 9). Closing the account and the five year clean-up erase it with the rest of the order's contact data.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { eraseShopper } from '../src/do/erase-shopper';
import { ensureCustomerAuthSchema } from '../src/do/customer-auth';
import { ensureReceiptSchema } from '../src/do/instapay-receipts';
import { orderAnonymizeOp } from '../src/do/job-ops-b';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));

const NOW = 1_700_000_000_000;

function world() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureCustomerAuthSchema(db);
  ensureReceiptSchema(db);
  const order = (id: string, customerId: string, createdAt: number) =>
    raw
      .prepare(
        `INSERT INTO orders (id, store_id, customer_id, order_number, status, subtotal, total, shipping_address, billing_address, checkout_ip, created_at)
         VALUES (?, 's1', ?, ?, 'delivered', 100, 100, '{}', '{}', '192.0.2.7', ?)`
      )
      .run(id, customerId, `ORD-${id}`, createdAt);
  const ip = (id: string) =>
    (raw.prepare('SELECT checkout_ip AS ip FROM orders WHERE id = ?').get(id) as { ip: unknown })
      .ip;
  return { db, order, ip };
}

describe('the checkout network address', () => {
  it("goes when the account is closed, another shopper's stays", () => {
    const w = world();
    w.order('mine', 'a', NOW);
    w.order('other', 'b', NOW);
    eraseShopper(w.db, {
      storeId: 's1',
      userId: 'a',
      role: 'customer',
      email: 'a@x.co',
      phone: null,
      smsPhoneKey: null,
      provenBuyerKey: null,
      actorId: 'a',
      capWindowMs: 1000,
      now: NOW,
    });
    expect(w.ip('mine')).toBeNull();
    expect(w.ip('other')).toBe('192.0.2.7');
  });

  it('goes in the five year clean-up, a newer order keeps it', () => {
    const w = world();
    w.order('old', 'a', 1000);
    w.order('new', 'a', NOW);
    orderAnonymizeOp(w.db, 's1', { cutoffMs: 2000, limit: 10 });
    expect(w.ip('old')).toBeNull();
    expect(w.ip('new')).toBe('192.0.2.7');
  });
});
