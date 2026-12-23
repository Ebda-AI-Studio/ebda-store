// Free text a courier sent about a parcel is erased with the order's contact data. Each status keeps its time, and the codes stay.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { scrubOrderCopies } from '../src/do/erase-shopper';

vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));

const HISTORY = JSON.stringify([
  { status: 'created', timestamp: '2026-01-01T00:00:00.000Z' },
  {
    status: 'returned',
    timestamp: '2026-01-02T00:00:00.000Z',
    location: 'Test St',
    description: 'Test Shopper refused',
  },
]);

function world() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  const shipment = (id: string, history: string) => {
    raw
      .prepare(
        `INSERT INTO orders (id, store_id, order_number, status, subtotal, total, shipping_address, billing_address)
         VALUES (?, 's1', ?, 'delivered', 100, 100, '{}', '{}')`
      )
      .run(id, `ORD-${id}`);
    raw
      .prepare(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, pickup_address, delivery_address,
                                status_history, error, return_reason_raw, return_reason_code, area_key, label_url)
         VALUES (?, 's1', ?, 'manual', ?, 'returned', '{}', '{}', ?, 'no answer from Test Shopper', 'Test Shopper refused', 'customer_refused',
                 'EG-C-nasr-city', 'https://courier.example/label.pdf')`
      )
      .run(`sh-${id}`, id, `TRK-${id}`, history);
  };
  const read = (id: string) => {
    const r = raw
      .prepare(
        'SELECT status, status_history, error, return_reason_raw, return_reason_code, area_key, label_url FROM shipments WHERE id = ?'
      )
      .get(`sh-${id}`) as Record<string, unknown>;
    return { ...r, status_history: JSON.parse(String(r.status_history)) as unknown };
  };
  return { db, shipment, read };
}

const CLEARED = {
  status: 'returned',
  error: null,
  return_reason_raw: null,
  return_reason_code: 'customer_refused',
  area_key: null,
  label_url: null,
};

describe('courier text on a parcel', () => {
  it('is erased for the given orders only; statuses, times and codes stay in order', () => {
    const w = world();
    w.shipment('a1', HISTORY);
    w.shipment('b1', HISTORY);
    const before = w.read('b1');
    const want = {
      ...CLEARED,
      status_history: [
        { status: 'created', timestamp: '2026-01-01T00:00:00.000Z' },
        { status: 'returned', timestamp: '2026-01-02T00:00:00.000Z' },
      ],
    };
    scrubOrderCopies(w.db, 's1', ['a1']);
    expect(w.read('a1')).toEqual(want);
    scrubOrderCopies(w.db, 's1', ['a1']); // a repeat changes nothing
    expect(w.read('a1')).toEqual(want);
    expect(w.read('b1')).toEqual(before);
  });

  it('an empty or odd history does not stop the erasure', () => {
    const w = world();
    w.shipment('empty', '[]');
    w.shipment('odd', '["Test Shopper"]');
    scrubOrderCopies(w.db, 's1', ['empty', 'odd']);
    for (const id of ['empty', 'odd'])
      expect(w.read(id)).toEqual({ ...CLEARED, status_history: [] });
  });
});
