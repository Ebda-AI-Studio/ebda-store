// The customer search index is derived from customers and guest orders. An erasure refreshes the rows it changed itself, in the
// same section, and leaves the rest of the queue to the next search.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { eraseShopper } from '../src/do/erase-shopper';
import { ensureCustomerAuthSchema } from '../src/do/customer-auth';
import { ensureReceiptSchema } from '../src/do/instapay-receipts';
import { orderAnonymizeOp } from '../src/do/job-ops-b';
import { ensureSearchIndex, flushSearchIndex } from '../src/do/search';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));

const NOW = 1_700_000_000_000;

function world(withIndex = true) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureCustomerAuthSchema(db);
  ensureReceiptSchema(db);
  if (withIndex) ensureSearchIndex(db);
  let n = 0;
  const customer = (id: string, userId: string, first: string) =>
    raw
      .prepare(
        `INSERT INTO customers (id, store_id, user_id, first_name, last_name, phone, email) VALUES (?, 's1', ?, ?, 'Tester', ?, ?)`
      )
      .run(id, userId, first, `0100000000${++n}`, `${userId}@x.co`);
  const guestOrder = (id: string, first: string, createdAt: number) =>
    raw
      .prepare(
        `INSERT INTO orders (id, store_id, customer_id, order_number, status, subtotal, total, shipping_address, billing_address, created_at)
         VALUES (?, 's1', NULL, ?, 'delivered', 100, 100, ?, '{}', ?)`
      )
      .run(
        id,
        `ORD-${id}`,
        JSON.stringify({ firstName: first, lastName: 'Tester', phone: '01000000002' }),
        createdAt
      );
  // read the index itself: a search would refresh it first and hide the difference
  const indexed = (id: string) =>
    db.all('SELECT name_doc, digits, email FROM customer_search_fts WHERE ref_id = ?', [id])[0];
  const dirty = () =>
    db.all('SELECT kind, id FROM search_dirty ORDER BY kind, id', []).map(r => `${r.kind}:${r.id}`);
  const erase = () =>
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
      now: NOW,
    });
  return { db, customer, guestOrder, indexed, dirty, erase };
}

describe('customer search index after an erasure', () => {
  it('holds only the anonymised name right away; other customers and the rest of the queue are untouched', () => {
    const w = world();
    w.customer('c-a', 'a', 'Mona');
    w.customer('c-b', 'b', 'Hoda');
    flushSearchIndex(w.db);
    expect(w.indexed('c-a')).toMatchObject({ digits: expect.stringContaining('1000000001') });
    w.customer('c-new', 'n', 'Waiting');
    w.erase();
    expect(w.indexed('c-a')).toEqual({
      name_doc: 'erased user',
      digits: '',
      email: 'erased-c-a@anonymized.local',
    });
    expect(w.indexed('c-b')).toMatchObject({ email: 'b@x.co' });
    expect(w.dirty()).toEqual(['customer:c-new']);
  });

  it('the five year clean-up refreshes the guest orders it changed', () => {
    const w = world();
    w.guestOrder('old', 'Mona', 1000);
    w.guestOrder('new', 'Hoda', NOW);
    flushSearchIndex(w.db);
    orderAnonymizeOp(w.db, 's1', { cutoffMs: 2000, limit: 10 });
    expect(w.indexed('old')).toMatchObject({ digits: '', email: '' });
    expect(String(w.indexed('old')?.name_doc).trim()).toBe('');
    expect(w.indexed('new')).toMatchObject({ digits: '01000000002' });
    expect(w.dirty()).toEqual([]);
  });

  it('a store without the index is erased as before', () => {
    const w = world(false);
    w.customer('c-a', 'a', 'Mona');
    expect(w.erase().crmRowsScrubbed).toBe(1);
  });
});
